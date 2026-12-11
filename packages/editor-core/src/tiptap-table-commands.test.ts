// @vitest-environment happy-dom
// 初版: Antigravity / Gemini 4 Neon / 2026-11-25 (#383)

import { CellSelection } from '@tiptap/pm/tables'
import fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vitest'

import { tableArbitrary } from './test-arbitraries'
import { createTestDocument } from './test-document'
import {
  currentCellId,
  destroyMountedEditors,
  documentWithTable,
  findCellPos,
  firstTable,
  mountEditor,
  mountNotation,
} from './test-table-editor'
import { writeTableNotation } from './test-table-notation'
import { TABLE_SHAPES, hasValidShape } from './test-table-shapes'

import type { Table } from './test-table-editor'
import type { TepstDocument } from '@tepst/platform'

const shapes = TABLE_SHAPES

afterEach(destroyMountedEditors)

describe('セルの結合（mergeCells）', () => {
  it('横・縦・矩形のセルを結合し、左上セルの id と中身を順に保ち、空セルは飛ばす（04 §4.7.5）', () => {
    const { store, editor, handle } = mountNotation(['| [a] | [_] | c |', '| [d] | [e] | f |'].join('\n'))
    expect(handle.canRunCommand('mergeCells')).toBe(true)
    expect(handle.commandPressed('mergeCells')).toBeUndefined()
    expect(handle.runCommand('mergeCells')).toBe(true)

    store.flush()
    const table = firstTable(store.getSnapshot().document)
    expect(table.rows[0]?.cells[0]).toEqual({
      id: 'c1-1',
      colSpan: 2,
      rowSpan: 2,
      children: [
        { type: 'paragraph', id: 'p1-1', children: [{ type: 'text', text: 'a' }] },
        { type: 'paragraph', id: 'p2-1', children: [{ type: 'text', text: 'd' }] },
        { type: 'paragraph', id: 'p2-2', children: [{ type: 'text', text: 'e' }] },
      ],
    })
    expect(table.rows[0]?.cells[1]?.id).toBe('c1-3')
    expect(table.rows[1]?.cells.map((cell) => cell.id)).toEqual(['c2-3'])
    expect(hasValidShape(table)).toBe(true)
    expect(currentCellId(editor)).toBe('c1-1')
    expect(editor.state.selection.$from.parent.textContent).toBe('e')
    expect(editor.state.selection.$from.parentOffset).toBe(1)
  })

  it('すべて空のセルを結合すると空のセル 1 つになり、カーソルがそのセル内にある', () => {
    const { store, editor, handle } = mountNotation(['| [_] | [_] |', '| a   | b   |'].join('\n'))
    expect(handle.runCommand('mergeCells')).toBe(true)

    store.flush()
    const table = firstTable(store.getSnapshot().document)
    expect(writeTableNotation({ table })).toBe(['| _ | < |', '| a | b |'].join('\n'))
    expect(table.rows[0]?.cells[0]?.id).toBe('c1-1')
    expect(currentCellId(editor)).toBe('c1-1')
  })

  it('見出し行の中だけの結合と、見出し列から本文列にまたがる横結合は実行できる', () => {
    const headerOnly = mountNotation(['headerRows=2', '| [A] | [B] |', '| [C] | [D] |', '| a   | b   |'].join('\n'))
    expect(headerOnly.handle.canRunCommand('mergeCells')).toBe(true)
    expect(headerOnly.handle.runCommand('mergeCells')).toBe(true)
    headerOnly.store.flush()
    expect(firstTable(headerOnly.store.getSnapshot().document).rows[0]?.cells[0]).toMatchObject({
      colSpan: 2,
      rowSpan: 2,
    })

    const acrossHeaderCol = mountNotation(['headerColumns=1', '| [A] | [b] |', '| c   | d   |'].join('\n'))
    expect(acrossHeaderCol.handle.canRunCommand('mergeCells')).toBe(true)
    expect(acrossHeaderCol.handle.runCommand('mergeCells')).toBe(true)
    acrossHeaderCol.store.flush()
    expect(firstTable(acrossHeaderCol.store.getSnapshot().document).rows[0]?.cells[0]).toMatchObject({
      colSpan: 2,
    })
  })

  it('表の外・通常カーソル・1 セル選択・見出し行をまたぐ選択では実行できない', () => {
    const outside = mountEditor(createTestDocument(['本文']))
    expect(outside.handle.canRunCommand('mergeCells')).toBe(false)
    expect(outside.handle.runCommand('mergeCells')).toBe(false)

    const cursorOnly = mountNotation('| *a | b |')
    const docBeforeCursor = cursorOnly.editor.state.doc
    const selBeforeCursor = cursorOnly.editor.state.selection
    expect(cursorOnly.handle.canRunCommand('mergeCells')).toBe(false)
    expect(cursorOnly.handle.runCommand('mergeCells')).toBe(false)
    expect(cursorOnly.editor.state.doc.eq(docBeforeCursor)).toBe(true)
    expect(cursorOnly.editor.state.selection.eq(selBeforeCursor)).toBe(true)

    const singleCell = mountNotation('| [a] | b |')
    expect(singleCell.handle.canRunCommand('mergeCells')).toBe(false)
    expect(singleCell.handle.runCommand('mergeCells')).toBe(false)

    const crossHeader = mountNotation(['headerRows=1', '| [A] | B |', '| [a] | b |'].join('\n'))
    const docBeforeCross = crossHeader.editor.state.doc
    const selBeforeCross = crossHeader.editor.state.selection
    expect(crossHeader.handle.canRunCommand('mergeCells')).toBe(false)
    expect(crossHeader.handle.runCommand('mergeCells')).toBe(false)
    expect(crossHeader.editor.state.doc.eq(docBeforeCross)).toBe(true)
    expect(crossHeader.editor.state.selection.eq(selBeforeCross)).toBe(true)
  })

  it('既存の結合セルを部分的に含む非矩形の選択では結合を拒否し、表を壊さない', () => {
    // 上・左から矩形に食い込む結合セル（a が rowSpan: 2、d〜f の外接矩形に a が食い込む）
    const overlapTop = mountNotation(['| a | b  | c |', '| ^ | d  | e |', '| f | g  | h |'].join('\n'))
    const dPos = findCellPos(overlapTop.editor.state.doc, 'c2-2')
    const fPos = findCellPos(overlapTop.editor.state.doc, 'c3-1')
    overlapTop.editor.view.dispatch(
      overlapTop.editor.state.tr.setSelection(CellSelection.create(overlapTop.editor.state.doc, dPos, fPos)),
    )
    const docBeforeTop = overlapTop.editor.state.doc
    const selBeforeTop = overlapTop.editor.state.selection
    expect(overlapTop.handle.canRunCommand('mergeCells')).toBe(false)
    expect(overlapTop.handle.runCommand('mergeCells')).toBe(false)
    expect(overlapTop.editor.state.doc.eq(docBeforeTop)).toBe(true)
    expect(overlapTop.editor.state.selection.eq(selBeforeTop)).toBe(true)

    // 右・下に矩形からはみ出す結合セル（e が colSpan: 2、b〜f の外接矩形から右にはみ出す）
    const overlapRight = mountNotation(['| a | b | c |', '| d | e | < |', '| f | g | h |'].join('\n'))
    const bPos = findCellPos(overlapRight.editor.state.doc, 'c1-2')
    const fRightPos = findCellPos(overlapRight.editor.state.doc, 'c3-1')
    overlapRight.editor.view.dispatch(
      overlapRight.editor.state.tr.setSelection(CellSelection.create(overlapRight.editor.state.doc, bPos, fRightPos)),
    )
    const docBeforeRight = overlapRight.editor.state.doc
    const selBeforeRight = overlapRight.editor.state.selection
    expect(overlapRight.handle.canRunCommand('mergeCells')).toBe(false)
    expect(overlapRight.handle.runCommand('mergeCells')).toBe(false)
    expect(overlapRight.editor.state.doc.eq(docBeforeRight)).toBe(true)
    expect(overlapRight.editor.state.selection.eq(selBeforeRight)).toBe(true)
  })

  it('行の全列を縦に結合すると cells が空の行になり、形が正しい', () => {
    const { store, handle } = mountNotation(['| [a] | [b] |', '| [c] | [d] |'].join('\n'))
    expect(handle.runCommand('mergeCells')).toBe(true)
    store.flush()
    const table = firstTable(store.getSnapshot().document)
    expect(table.rows[0]?.cells).toHaveLength(1)
    expect(table.rows[0]?.cells[0]).toMatchObject({ colSpan: 2, rowSpan: 2 })
    expect(table.rows[1]?.cells).toEqual([])
    expect(hasValidShape(table)).toBe(true)
  })
})

describe('セルの分割（splitCell）', () => {
  it('結合したセルを 1×1 に分割し、左上セルの id と中身を保ち、他に空セルを作る', () => {
    const { store, editor, handle } = mountNotation(['| *a | < | c |', '| ^  | ^ | f |'].join('\n'))
    expect(handle.canRunCommand('splitCell')).toBe(true)
    expect(handle.commandPressed('splitCell')).toBeUndefined()
    expect(handle.runCommand('splitCell')).toBe(true)

    store.flush()
    const table = firstTable(store.getSnapshot().document)
    expect(table.rows[0]?.cells[0]).toEqual({
      id: 'c1-1',
      children: [{ type: 'paragraph', id: 'p1-1', children: [{ type: 'text', text: 'a' }] }],
    })
    expect(table.rows[0]?.cells[1]?.children).toEqual([])
    expect(table.rows[0]?.cells[1]?.id).toMatch(/^new-/u)
    expect(table.rows[0]?.cells[2]?.id).toBe('c1-3')
    expect(table.rows[1]?.cells.slice(0, 2).every((cell) => cell.children.length === 0)).toBe(true)
    expect(table.rows[1]?.cells[2]?.id).toBe('c2-3')
    expect(currentCellId(editor)).toBe('c1-1')
    expect(hasValidShape(table)).toBe(true)
  })

  it('範囲選択に結合セルが含まれるときはすべて 1×1 に分割し、カーソルは範囲の左上セルにある', () => {
    const { store, editor, handle } = mountNotation(['| [a] | < |', '| [b] | [c] |'].join('\n'))
    expect(handle.canRunCommand('splitCell')).toBe(true)
    expect(handle.runCommand('splitCell')).toBe(true)

    store.flush()
    const table = firstTable(store.getSnapshot().document)
    expect(table.rows[0]?.cells.length).toBe(2)
    expect(table.rows[0]?.cells[0]).toMatchObject({ id: 'c1-1' })
    expect(table.rows[0]?.cells[0]?.colSpan).toBeUndefined()
    expect(table.rows[0]?.cells[1]?.children).toEqual([])
    expect(currentCellId(editor)).toBe('c1-1')
  })

  it('表の外・1×1 の単一セル・結合セルを含まない範囲選択では実行できない', () => {
    const outside = mountEditor(createTestDocument(['本文']))
    expect(outside.handle.canRunCommand('splitCell')).toBe(false)
    expect(outside.handle.runCommand('splitCell')).toBe(false)

    const plainCursor = mountNotation('| *a | b |')
    expect(plainCursor.handle.canRunCommand('splitCell')).toBe(false)
    expect(plainCursor.handle.runCommand('splitCell')).toBe(false)

    const plainRange = mountNotation('| [a] | [b] |')
    const docBefore = plainRange.editor.state.doc
    expect(plainRange.handle.canRunCommand('splitCell')).toBe(false)
    expect(plainRange.handle.runCommand('splitCell')).toBe(false)
    expect(plainRange.editor.state.doc.eq(docBefore)).toBe(true)
  })
})

describe('見出し行・列の切り替え（toggleHeaderRow / toggleHeaderColumn）', () => {
  it('見出し行を 0 ↔ 1・2 → 0 に切り替え、id と選択を保つ', () => {
    const { store, editor, handle } = mountNotation(['| *A | B |', '| a  | b |'].join('\n'))
    expect(handle.canRunCommand('toggleHeaderRow')).toBe(true)
    expect(handle.commandPressed('toggleHeaderRow')).toBe(false)

    expect(handle.runCommand('toggleHeaderRow')).toBe(true)
    store.flush()
    expect(handle.commandPressed('toggleHeaderRow')).toBe(true)
    expect(firstTable(store.getSnapshot().document).headerRows).toBe(1)
    expect(currentCellId(editor)).toBe('c1-1')

    expect(handle.runCommand('toggleHeaderRow')).toBe(true)
    store.flush()
    expect(handle.commandPressed('toggleHeaderRow')).toBe(false)
    expect(firstTable(store.getSnapshot().document).headerRows).toBeUndefined()

    const multi = mountNotation(['headerRows=2', '| *A | B |', '| C  | D |', '| a  | b |'].join('\n'))
    expect(multi.handle.commandPressed('toggleHeaderRow')).toBe(true)
    expect(multi.handle.runCommand('toggleHeaderRow')).toBe(true)
    multi.store.flush()
    expect(multi.handle.commandPressed('toggleHeaderRow')).toBe(false)
    expect(firstTable(multi.store.getSnapshot().document).headerRows).toBeUndefined()
  })

  it('1 行目に縦結合セルがあるとき、見出し行 0 → 1 は見出し行をまたぐため拒否する', () => {
    const { editor, handle } = mountNotation(['| *a | b |', '| ^  | c |'].join('\n'))
    const docBefore = editor.state.doc
    const selBefore = editor.state.selection
    expect(handle.canRunCommand('toggleHeaderRow')).toBe(false)
    expect(handle.runCommand('toggleHeaderRow')).toBe(false)
    expect(editor.state.doc.eq(docBefore)).toBe(true)
    expect(editor.state.selection.eq(selBefore)).toBe(true)
  })

  it('見出し列を 0 ↔ 1・2 → 0 に切り替え、1 列目に横結合があっても切り替えられる', () => {
    const { store, editor, handle } = mountNotation(['| *a | < | c |', '| d  | e | f |'].join('\n'))
    expect(handle.canRunCommand('toggleHeaderColumn')).toBe(true)
    expect(handle.commandPressed('toggleHeaderColumn')).toBe(false)

    expect(handle.runCommand('toggleHeaderColumn')).toBe(true)
    store.flush()
    expect(handle.commandPressed('toggleHeaderColumn')).toBe(true)
    expect(firstTable(store.getSnapshot().document).headerColumns).toBe(1)
    expect(currentCellId(editor)).toBe('c1-1')

    expect(handle.runCommand('toggleHeaderColumn')).toBe(true)
    store.flush()
    expect(handle.commandPressed('toggleHeaderColumn')).toBe(false)
    expect(firstTable(store.getSnapshot().document).headerColumns).toBeUndefined()

    const multi = mountNotation(['headerColumns=2', '| *A | B | c |'].join('\n'))
    expect(multi.handle.commandPressed('toggleHeaderColumn')).toBe(true)
    expect(multi.handle.runCommand('toggleHeaderColumn')).toBe(true)
    multi.store.flush()
    expect(firstTable(multi.store.getSnapshot().document).headerColumns).toBeUndefined()
  })

  it('表の外では実行できず、pressed も false である', () => {
    const { handle } = mountEditor(createTestDocument(['本文']))
    expect(handle.canRunCommand('toggleHeaderRow')).toBe(false)
    expect(handle.canRunCommand('toggleHeaderColumn')).toBe(false)
    expect(handle.commandPressed('toggleHeaderRow')).toBe(false)
    expect(handle.commandPressed('toggleHeaderColumn')).toBe(false)
  })
})

describe('Undo / Redo で文書と選択を戻す', () => {
  it('mergeCells は Undo で元のセルと向きの付いた CellSelection に戻り、Redo で再結合される', () => {
    const { store, editor, handle } = mountNotation(['| [#a] | [b] |', '| [c]  | [@d] |'].join('\n'))
    const docBefore = store.getSnapshot().document
    expect(editor.state.selection).toBeInstanceOf(CellSelection)
    const selBefore = editor.state.selection
    expect(handle.runCommand('mergeCells')).toBe(true)
    store.flush()
    const docAfter = store.getSnapshot().document
    const selAfter = editor.state.selection

    store.undo()
    expect(store.getSnapshot().document).toEqual(docBefore)
    expect(editor.state.selection).toBeInstanceOf(CellSelection)
    expect(editor.state.selection.eq(selBefore)).toBe(true)

    store.redo()
    expect(store.getSnapshot().document).toEqual(docAfter)
    expect(editor.state.selection.eq(selAfter)).toBe(true)
  })

  it.each([
    ['splitCell', ['| *a | < |', '| b  | c |'].join('\n'), 'splitCell'],
    ['toggleHeaderRow', ['| *A | B |', '| a  | b |'].join('\n'), 'toggleHeaderRow'],
    ['toggleHeaderColumn', ['| *A | b |', '| C  | d |'].join('\n'), 'toggleHeaderColumn'],
  ] as const)('%s は Undo / Redo で元の文書と選択に戻る', (_label, notation, command) => {
    const { store, editor, handle } = mountNotation(notation)
    const docBefore = store.getSnapshot().document
    const selBefore = editor.state.selection

    expect(handle.runCommand(command)).toBe(true)
    store.flush()
    const docAfter = store.getSnapshot().document
    const selAfter = editor.state.selection

    store.undo()
    expect(store.getSnapshot().document).toEqual(docBefore)
    expect(editor.state.selection.eq(selBefore)).toBe(true)

    store.redo()
    expect(store.getSnapshot().document).toEqual(docAfter)
    expect(editor.state.selection.eq(selAfter)).toBe(true)
  })

  it.each([
    ['splitCell', ['| [a] | < |', '| [b] | [c] |'].join('\n'), 'splitCell'],
    ['toggleHeaderRow', ['| [A] | [B] |', '| a   | b   |'].join('\n'), 'toggleHeaderRow'],
    ['toggleHeaderColumn', ['| [A] | b |', '| [C] | d |'].join('\n'), 'toggleHeaderColumn'],
  ] as const)('%s は CellSelection からの実行でも Undo / Redo で元の文書と選択に戻る', (_label, notation, command) => {
    const { store, editor, handle } = mountNotation(notation)
    const docBefore = store.getSnapshot().document
    expect(editor.state.selection).toBeInstanceOf(CellSelection)
    const selBefore = editor.state.selection

    expect(handle.runCommand(command)).toBe(true)
    store.flush()
    const docAfter = store.getSnapshot().document
    const selAfter = editor.state.selection

    store.undo()
    expect(store.getSnapshot().document).toEqual(docBefore)
    expect(editor.state.selection).toBeInstanceOf(CellSelection)
    expect(editor.state.selection.eq(selBefore)).toBe(true)

    store.redo()
    expect(store.getSnapshot().document).toEqual(docAfter)
    expect(editor.state.selection.eq(selAfter)).toBe(true)
  })

  it('異なる表のセル位置を持つ CellSelection を復元しようとしても例外にならずフォールバックする', () => {
    const t1: Table = {
      type: 'table',
      id: 't1',
      rows: [{ id: 'r1', cells: [{ id: 'c1', children: [] }] }],
    }
    const t2: Table = {
      type: 'table',
      id: 't2',
      rows: [{ id: 'r2', cells: [{ id: 'c2', children: [] }] }],
    }
    const initial: TepstDocument = { ...createTestDocument([]), body: [t1, t2] }
    const { store, editor } = mountEditor(initial)
    const c1Pos = findCellPos(editor.state.doc, 'c1')
    const c2Pos = findCellPos(editor.state.doc, 'c2')
    const next: TepstDocument = {
      ...initial,
      body: [{ ...t1, headerRows: 1 }, t2],
    }
    store.commit(next, {
      selectionBefore: { anchor: c1Pos, head: c2Pos, kind: 'cell' },
    })
    expect(() => {
      store.undo()
    }).not.toThrow()
    expect(editor.state.selection).not.toBeInstanceOf(CellSelection)
  })
})

describe('tableArbitrary の網羅性', () => {
  it('colSpan・rowSpan・cells が空の行を含む結合表を生成する', () => {
    const samples = fc.sample(tableArbitrary, { numRuns: 100, seed: 1 })
    expect(samples.some((table) => table.rows.some((row) => row.cells.some((cell) => (cell.colSpan ?? 1) > 1)))).toBe(
      true,
    )
    expect(samples.some((table) => table.rows.some((row) => row.cells.some((cell) => (cell.rowSpan ?? 1) > 1)))).toBe(
      true,
    )
    expect(samples.some((table) => table.rows.some((row) => row.cells.length === 0))).toBe(true)
  }, 15_000)
})

describe('fixtures/table-shapes.json の結合表での編集', () => {
  it.each(shapes.filter((shape) => shape.valid && shape.canonical !== false))(
    '有効な標本 $name を分割・見出し切り替え・再結合しても形が壊れない',
    ({ table }) => {
      const { store, editor, handle } = mountEditor(documentWithTable(table))
      let firstCellPos = -1
      let lastCellPos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'tableCell') {
          if (firstCellPos < 0) firstCellPos = pos
          lastCellPos = pos
        }
        return !node.isAtom
      })
      if (firstCellPos >= 0 && lastCellPos >= 0 && firstCellPos !== lastCellPos) {
        editor.view.dispatch(
          editor.state.tr.setSelection(CellSelection.create(editor.state.doc, firstCellPos, lastCellPos)),
        )
      }
      if (handle.canRunCommand('splitCell')) {
        expect(handle.runCommand('splitCell')).toBe(true)
      }
      if (handle.canRunCommand('toggleHeaderRow')) {
        expect(handle.runCommand('toggleHeaderRow')).toBe(true)
      }
      if (handle.canRunCommand('toggleHeaderColumn')) {
        expect(handle.runCommand('toggleHeaderColumn')).toBe(true)
      }
      store.flush()
      expect(hasValidShape(firstTable(store.getSnapshot().document))).toBe(true)

      // 分割後・見出し切り替え後の表に対して矩形選択で mergeCells を実行しても形が壊れない
      let mergeFirst = -1
      let mergeLast = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'tableCell') {
          if (mergeFirst < 0) mergeFirst = pos
          mergeLast = pos
        }
        return !node.isAtom
      })
      if (mergeFirst >= 0 && mergeLast >= 0 && mergeFirst !== mergeLast) {
        editor.view.dispatch(
          editor.state.tr.setSelection(CellSelection.create(editor.state.doc, mergeFirst, mergeLast)),
        )
        if (handle.canRunCommand('mergeCells')) {
          expect(handle.runCommand('mergeCells')).toBe(true)
          store.flush()
          expect(hasValidShape(firstTable(store.getSnapshot().document))).toBe(true)
        }
      }
    },
  )
})
