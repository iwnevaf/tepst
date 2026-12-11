// 初版: Claude Code / Opus 5.5 / 2026-11-28 (#382)
//
// 表の挿入・削除と、行・列の追加・削除の command（04 §4.7.6）と、Tab・Shift+Tab のセルの移動（§4.7.7）。
//
// - prosemirror-tables の `addRow*`・`deleteRow` などは使わない。見出しのセルを別の型で持つ前提や、列の幅（`colwidth`）を扱う前提で、
//   04 §4.7.5・§4.7.6 の規則（見出しの数の増減・縦に結合したセルの起点の行を消したときに下へ移す・カーソルの移し方）と合わないため。
//   `TableMap` でマスを調べ、セルの挿入・削除と `rowspan`・`colspan` の変更だけで形を変える。変えた後の表は形が正しいので、
//   正規化（tiptap-table.ts）は何もしない。
// - 新しく作る行とセルには `id` を付けない。ブロックの id のプラグイン（tiptap-adapter.ts）が、同じ transaction の後で `createBlockId` で振る
//   （#383 の分割と同じ）。
// - 「対象のセル」は、カーソルのあるセル、またはセルの範囲の選択に入る全部のセル（§4.7.6）。範囲の選択は、起点と終点のセルの外接矩形に
//   左上のマスがあるセル全部で（prosemirror-tables の `CellSelection` と同じ）、そのセルが矩形の外へ伸びるなら、伸びた先までを対象の範囲にする。

import { NodeSelection, Selection, TextSelection } from '@tiptap/pm/state'
import { CellSelection, TableMap } from '@tiptap/pm/tables'

import { findSelectionFrom } from './tiptap-figure'
import { CODE_BLOCK } from './tiptap-schema'
import { TABLE, TABLE_CELL, keepCellSelection, readTableNumber } from './tiptap-table'
import { findTableContext } from './tiptap-table-commands'

import type { TableContext } from './tiptap-table-commands'
import type { CommandProps } from '@tiptap/core'
import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import type { Rect } from '@tiptap/pm/tables'

export type TableStructureCommandName =
  | 'insertTable'
  | 'deleteTable'
  | 'addRowBefore'
  | 'addRowAfter'
  | 'addColumnBefore'
  | 'addColumnAfter'
  | 'deleteRow'
  | 'deleteColumn'

type TiptapCommand = (props: CommandProps) => boolean

/** `insertTable` の大きさを省略したときの行と列の数（§4.7.6） */
export const DEFAULT_TABLE_SIZE = 3

/**
 * 作れる表の大きさの、実行環境の上限（JavaScript の配列の長さの上限）。列・行の数の製品としての上限は #170 で決めるもので、これとは別である。
 * マスの数がこれを超える表は、行やセルの配列を作る前に断る（`Array.from` が例外を投げるため）
 */
const MAX_TABLE_SLOTS = 2 ** 32 - 1

const isTableSize = (rows: number, columns: number): boolean =>
  Number.isSafeInteger(rows) &&
  Number.isSafeInteger(columns) &&
  rows >= 1 &&
  columns >= 1 &&
  rows * columns <= MAX_TABLE_SLOTS

const hasAncestor = ($pos: ResolvedPos, name: string): boolean => {
  for (let depth = $pos.depth; depth >= 0; depth -= 1) {
    if ($pos.node(depth).type.name === name) return true
  }
  return false
}

/** `$pos` を囲む最も内側のセルの深さ。セルの外なら `undefined` */
export const cellDepthAt = ($pos: ResolvedPos): number | undefined => {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === TABLE_CELL) return depth
  }
  return undefined
}

const emptyCell = (tr: Transaction): ProseMirrorNode | undefined => {
  const { tableCell, paragraph } = tr.doc.type.schema.nodes
  return tableCell?.create(null, paragraph?.create())
}

/**
 * 見出し行 1 行の表を、`insertContent` と同じ位置に入れる（文の途中なら段落を分け、空の段落なら置き換える）。
 * 1 行目 1 列目のセルにカーソルを移す。表のセルの中（表の中に表は作らない。§4.7.2）とコードブロックの中では実行できない。
 * 行か列が 1 未満か整数でなければ、何もしない（§4.7.6。`canRun` は名前だけで判定するので大きさを見ない）。
 * マスの数が `MAX_TABLE_SLOTS` を超えるときも、例外にせず何もしない
 */
export const insertTable =
  (rows: number, columns: number): TiptapCommand =>
  ({ state, tr, dispatch, commands }) => {
    if (!isTableSize(rows, columns)) return false
    const { selection } = state
    if (selection instanceof CellSelection) return false
    if (
      [selection.$from, selection.$to].some(($pos) => hasAncestor($pos, TABLE_CELL) || hasAncestor($pos, CODE_BLOCK))
    ) {
      return false
    }
    const { table: tableType, tableRow } = state.schema.nodes
    const cell = emptyCell(tr)
    if (tableType === undefined || tableRow === undefined || cell === undefined) return false
    const table = tableType.create(
      { headerRows: 1 },
      Array.from({ length: rows }, () =>
        tableRow.create(
          null,
          Array.from({ length: columns }, () => cell),
        ),
      ),
    )
    if (!commands.insertContent(table)) return false
    if (dispatch === undefined) return true
    // 入れたノードはそのまま文書に入るので、同じノードを探す（段落を分けると、入れた位置は選択の位置からずれる）
    let tablePos: number | undefined
    tr.doc.descendants((node, pos) => {
      if (tablePos !== undefined) return false
      if (node === table) {
        tablePos = pos
        return false
      }
      return !node.isAtom
    })
    if (tablePos !== undefined) {
      // 表・行・セル・段落の開始で 1 つずつ進んだ位置が、最初のセルの段落の中
      tr.setSelection(TextSelection.create(tr.doc, tablePos + 4))
    }
    return true
  }

/**
 * 表を消し、水平線を入れた後と同じ規則（04 §1.1）でカーソルを移す: 後ろで最初に文字を打てる位置に移し、無ければ表を空の段落で置き換えて、
 * そこに移す。表が親（文書・引用・項目）のただ 1 つのブロックなら、親を空にしないよう、後ろに文字を打てる位置があっても空の段落で置き換える
 * （エージェント決定 / 2026-11-28 / #382）
 */
const removeTable = (tr: Transaction, tablePos: number, tableSize: number): void => {
  const $pos = tr.doc.resolve(tablePos)
  const { paragraph } = tr.doc.type.schema.nodes
  const next = $pos.parent.childCount === 1 ? null : Selection.findFrom(tr.doc.resolve(tablePos + tableSize), 1, true)
  if (
    next === null &&
    paragraph !== undefined &&
    $pos.parent.canReplaceWith($pos.index(), $pos.index() + 1, paragraph)
  ) {
    tr.replaceWith(tablePos, tablePos + tableSize, paragraph.create())
    tr.setSelection(TextSelection.create(tr.doc, tablePos + 1))
    return
  }
  tr.delete(tablePos, tablePos + tableSize)
  const $after = tr.doc.resolve(tablePos)
  tr.setSelection(Selection.findFrom($after, 1, true) ?? Selection.near($after))
}

const deleteTable: TiptapCommand = ({ state, tr, dispatch }) => {
  const context = findTableContext(state)
  if (context === undefined) return false
  if (dispatch !== undefined) removeTable(tr, context.tablePos, context.table.nodeSize)
  return true
}

/**
 * マス `(y, x)` を覆うセルの、表の中身の先頭からの位置。表の範囲の外なら `undefined`。
 * `TableMap.map` は行を続けて並べた配列なので、`x` が列の数と同じだと次の行の先頭のマスを指してしまう。範囲を先に確かめる
 */
const slotAt = (map: TableMap, y: number, x: number): number | undefined =>
  y >= 0 && x >= 0 && y < map.height && x < map.width ? map.map[y * map.width + x] : undefined

const unionRect = (a: Rect, b: Rect): Rect => ({
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
})

/** 対象のセルの外接矩形（ファイルの先頭のコメント） */
const targetRect = ({ map, rect }: TableContext): Rect =>
  map.cellsInRect(rect).reduce((result, offset) => unionRect(result, map.findCell(offset)), rect)

/** 表の各行の開始位置（文書の位置） */
const rowPositions = ({ table, tableStart }: TableContext): number[] => {
  const positions: number[] = []
  table.forEach((_row, offset) => {
    positions.push(tableStart + offset)
  })
  return positions
}

/**
 * 行 `y` の列 `x` に置くセルの、行の中の挿入位置（変更前の文書の位置）。
 * 行 `y` を起点とするセルのうち、`x` 以降に始まる最初のセルの前。無ければ行の末尾。
 * 行の中のセルは左から空いた位置に置かれ（05 §2）、`x` より左のマスは全部ふさがっているので、ここに入れたセルは列 `x` に置かれる
 */
const cellInsertPosition = (context: TableContext, rows: readonly number[], y: number, x: number): number => {
  const { map, table, tableStart } = context
  for (let column = x; column < map.width; column += 1) {
    const offset = slotAt(map, y, column)
    if (offset === undefined) break
    const rect = map.findCell(offset)
    if (rect.top === y && rect.left === column) return tableStart + offset
  }
  const rowPos = rows[y] ?? tableStart
  return rowPos + (table.child(y).nodeSize - 1)
}

/** 表の中の、指定したマスを覆うセルの位置。表の範囲の外なら `undefined` */
const cellPositionAt = (tr: Transaction, tablePos: number, y: number, x: number): number | undefined => {
  const table = tr.doc.nodeAt(tablePos)
  if (table?.type.name !== TABLE) return undefined
  const offset = slotAt(TableMap.get(table), y, x)
  return offset === undefined ? undefined : tablePos + 1 + offset
}

/**
 * セルの中身の末尾にカーソルを置く（記法の `*`）。セルの中に文字を打てる位置があれば、その最も後ろに置く。
 * 末尾の編集できないブロックを選ぶと、次に打った文字でそのブロックが消えるため。文字を打てる位置が無ければ、末尾に最も近い選択にする
 */
const selectCellEnd = (tr: Transaction, cellPos: number): void => {
  const cell = tr.doc.nodeAt(cellPos)
  if (cell === null) return
  const $end = tr.doc.resolve(cellPos + cell.nodeSize - 1)
  const text = Selection.findFrom($end, -1, true)
  tr.setSelection(
    text !== null && text.from > cellPos ? text : (findSelectionFrom($end, -1) ?? Selection.near($end, -1)),
  )
}

/**
 * 行 `y`（0 から数える。行の数と同じなら末尾）に、中身の無いセルの行を足す。足す位置を縦にまたぐセルは `rowspan` を 1 増やす。
 * 足した行の位置が足す前の `headerRows` より小さければ、見出し行にする（§4.7.6）
 */
const insertRow = (tr: Transaction, context: TableContext, y: number): void => {
  const { map, table, tableStart, tablePos } = context
  const { tableRow } = tr.doc.type.schema.nodes
  if (tableRow === undefined) return
  const cells: ProseMirrorNode[] = []
  const grown = new Set<number>()
  for (let x = 0; x < map.width; x += 1) {
    // 足す位置の上と下のマスが同じセルなら、そのセルは足す位置を縦にまたぐ
    const offset = slotAt(map, y, x)
    if (offset !== undefined && slotAt(map, y - 1, x) === offset) {
      if (!grown.has(offset)) {
        grown.add(offset)
        const cell = table.nodeAt(offset)
        if (cell !== null)
          tr.setNodeAttribute(tr.mapping.map(tableStart + offset), 'rowspan', readTableNumber(cell, 'rowspan', 1) + 1)
      }
      continue
    }
    const cell = emptyCell(tr)
    if (cell !== undefined) cells.push(cell)
  }
  const rows = rowPositions(context)
  const rowPos = rows[y] ?? tableStart + table.content.size
  tr.insert(tr.mapping.map(rowPos), tableRow.create(null, cells))
  const headerRows = readTableNumber(table, 'headerRows', 0)
  if (y < headerRows) tr.setNodeAttribute(tablePos, 'headerRows', headerRows + 1)
}

const addRow =
  (side: 'before' | 'after'): TiptapCommand =>
  ({ state, tr, dispatch }) => {
    const context = findTableContext(state)
    if (context === undefined) return false
    if (dispatch === undefined) return true
    const rect = targetRect(context)
    insertRow(tr, context, side === 'before' ? rect.top : rect.bottom)
    keepCellSelection(tr, state.selection)
    return true
  }

const addColumn =
  (side: 'before' | 'after'): TiptapCommand =>
  ({ state, tr, dispatch }) => {
    const context = findTableContext(state)
    if (context === undefined) return false
    if (dispatch === undefined) return true
    const { map, table, tableStart, tablePos } = context
    const rect = targetRect(context)
    const x = side === 'before' ? rect.left : rect.right
    const rows = rowPositions(context)
    const grown = new Set<number>()
    for (let y = 0; y < map.height; y += 1) {
      // 足す位置の左と右のマスが同じセルなら、そのセルは足す位置を横にまたぐ
      const offset = slotAt(map, y, x)
      if (offset !== undefined && slotAt(map, y, x - 1) === offset) {
        if (!grown.has(offset)) {
          grown.add(offset)
          const cell = table.nodeAt(offset)
          if (cell !== null)
            tr.setNodeAttribute(tr.mapping.map(tableStart + offset), 'colspan', readTableNumber(cell, 'colspan', 1) + 1)
        }
        continue
      }
      const cell = emptyCell(tr)
      if (cell !== undefined) tr.insert(tr.mapping.map(cellInsertPosition(context, rows, y, x)), cell)
    }
    const headerColumns = readTableNumber(table, 'headerColumns', 0)
    if (x < headerColumns) tr.setNodeAttribute(tablePos, 'headerColumns', headerColumns + 1)
    keepCellSelection(tr, state.selection)
    return true
  }

/** 範囲 `[start, end)` のうち、先頭から `count` 個（見出しの数）に入る数 */
const overlapWithHeader = (start: number, end: number, count: number): number =>
  Math.max(0, Math.min(end, count) - start)

/** `[top, bottom)` の行にかかるセルの位置（重複なし。左上から読む順） */
const cellsInRows = ({ map }: TableContext, top: number, bottom: number, left = 0, right = map.width): number[] => {
  const offsets: number[] = []
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const offset = slotAt(map, y, x)
      if (offset !== undefined && !offsets.includes(offset)) offsets.push(offset)
    }
  }
  return offsets
}

/**
 * 対象のセルがかかる行を全部消す。上から縦にかかるセルは `rowspan` を縮め、消す行を起点にして下へ伸びるセルは、`id` と中身を保って
 * 消した範囲の直後の行へ移す（§4.7.5）。全部の行を消すなら表を消す。カーソルは、消した位置の直後（無ければ直前）の行の、範囲の左の列のセル
 */
const deleteRow: TiptapCommand = ({ state, tr, dispatch }) => {
  const context = findTableContext(state)
  if (context === undefined) return false
  if (dispatch === undefined) return true
  const { map, table, tableStart, tablePos } = context
  const { top, bottom, left } = targetRect(context)
  if (top === 0 && bottom === map.height) {
    removeTable(tr, tablePos, table.nodeSize)
    return true
  }
  const rows = rowPositions(context)
  const moved: { readonly left: number; readonly cell: ProseMirrorNode }[] = []
  for (const offset of cellsInRows(context, top, bottom)) {
    const cell = table.nodeAt(offset)
    if (cell === null) continue
    const rect = map.findCell(offset)
    if (rect.top < top) {
      const rowspan = readTableNumber(cell, 'rowspan', 1) - (Math.min(rect.bottom, bottom) - top)
      tr.setNodeAttribute(tr.mapping.map(tableStart + offset), 'rowspan', rowspan)
    } else if (rect.bottom > bottom) {
      moved.push({
        left: rect.left,
        cell: cell.type.create({ ...cell.attrs, rowspan: rect.bottom - bottom }, cell.content),
      })
    }
  }
  // 移すセルは左から順に入れる。同じ位置に入れるときは、写した位置が先に入れたセルの後ろになる
  for (const { left: column, cell } of moved.sort((a, b) => a.left - b.left)) {
    tr.insert(tr.mapping.map(cellInsertPosition(context, rows, bottom, column)), cell)
  }
  const start = rows[top] ?? tableStart
  const end = rows[bottom] ?? tableStart + table.content.size
  tr.delete(tr.mapping.map(start), tr.mapping.map(end))
  const headerRows = readTableNumber(table, 'headerRows', 0)
  const removedHeaders = overlapWithHeader(top, bottom, headerRows)
  if (removedHeaders > 0) tr.setNodeAttribute(tablePos, 'headerRows', headerRows - removedHeaders)

  const height = map.height - (bottom - top)
  const cellPos = cellPositionAt(tr, tablePos, top < height ? top : top - 1, left)
  if (cellPos !== undefined) selectCellEnd(tr, cellPos)
  return true
}

/**
 * 対象のセルがかかる列を全部消す。横にかかるセルは `colspan` を縮め、消す列に収まるセルは消す。全部の列を消すなら表を消す。
 * カーソルは、消した位置の直後（無ければ直前）の列の、範囲の上の行のセル
 */
const deleteColumn: TiptapCommand = ({ state, tr, dispatch }) => {
  const context = findTableContext(state)
  if (context === undefined) return false
  if (dispatch === undefined) return true
  const { map, table, tableStart, tablePos } = context
  const { top, left, right } = targetRect(context)
  if (left === 0 && right === map.width) {
    removeTable(tr, tablePos, table.nodeSize)
    return true
  }
  const removed: number[] = []
  for (const offset of cellsInRows(context, 0, map.height, left, right)) {
    const cell = table.nodeAt(offset)
    if (cell === null) continue
    const rect = map.findCell(offset)
    const overlap = Math.min(rect.right, right) - Math.max(rect.left, left)
    if (overlap === rect.right - rect.left) {
      removed.push(offset)
    } else {
      tr.setNodeAttribute(tr.mapping.map(tableStart + offset), 'colspan', readTableNumber(cell, 'colspan', 1) - overlap)
    }
  }
  // 後ろから消すと、前のセルの位置は変わらない
  for (const offset of removed.sort((a, b) => b - a)) {
    const cell = table.nodeAt(offset)
    if (cell !== null)
      tr.delete(tr.mapping.map(tableStart + offset), tr.mapping.map(tableStart + offset + cell.nodeSize))
  }
  const headerColumns = readTableNumber(table, 'headerColumns', 0)
  const removedHeaders = overlapWithHeader(left, right, headerColumns)
  if (removedHeaders > 0) tr.setNodeAttribute(tablePos, 'headerColumns', headerColumns - removedHeaders)

  const width = map.width - (right - left)
  const cellPos = cellPositionAt(tr, tablePos, top, left < width ? left : left - 1)
  if (cellPos !== undefined) selectCellEnd(tr, cellPos)
  return true
}

/** 名前だけで実行できるかを判定するための command（`insertTable` は既定の大きさ） */
export const TABLE_STRUCTURE_COMMANDS: Record<TableStructureCommandName, TiptapCommand> = {
  insertTable: insertTable(DEFAULT_TABLE_SIZE, DEFAULT_TABLE_SIZE),
  deleteTable,
  addRowBefore: addRow('before'),
  addRowAfter: addRow('after'),
  addColumnBefore: addColumn('before'),
  addColumnAfter: addColumn('after'),
  deleteRow,
  deleteColumn,
}

/**
 * セルの中身を全部選ぶ（Tab の移り先。§4.7.7）。最初の文字ブロックの先頭から最後の文字ブロックの末尾までの範囲にする。
 * 文字ブロックが無い（中身が編集できないブロックだけの）セルでは、最初のブロックを選ぶ
 */
const selectCellContent = (tr: Transaction, cellPos: number): void => {
  const cell = tr.doc.nodeAt(cellPos)
  if (cell === null) return
  let from: number | undefined
  let to: number | undefined
  cell.descendants((node, offset) => {
    if (!node.isTextblock) return !node.isAtom
    const start = cellPos + 1 + offset + 1
    from ??= start
    to = start + node.content.size
    return false
  })
  if (from !== undefined && to !== undefined) {
    tr.setSelection(TextSelection.create(tr.doc, from, to))
  } else if (cell.firstChild !== null && NodeSelection.isSelectable(cell.firstChild)) {
    tr.setSelection(NodeSelection.create(tr.doc, cellPos + 1))
  } else {
    tr.setSelection(Selection.near(tr.doc.resolve(cellPos + 1)))
  }
}

/** 表の全部のセルの位置を、文書の順（行ごとに、行の中のセルの順）で並べる。縦に結合したセルは、起点の行のセルとして数える */
export const tableCellPositions = (table: ProseMirrorNode, tablePos: number): number[] => {
  const cells: number[] = []
  table.descendants((node, offset) => {
    if (node.type.name === TABLE_CELL) cells.push(tablePos + 1 + offset)
    return node.type.name !== TABLE_CELL
  })
  return cells
}

interface AdjacentCell {
  readonly table: ProseMirrorNode
  readonly tablePos: number
  readonly cellPos: number
  /** 文書の順で `direction` の側の隣のセル。無ければ `undefined` */
  readonly target: number | undefined
}

/**
 * Tab・Shift+Tab の起点のセルと、その隣のセル。セルの範囲の選択では、起点と終点ではなく、選んだ全部のセルの中で文書の順の最後（最初）の
 * セルを起点にする（起点と終点が対角にあると、どちらも端にならない）。表の中でなければ `undefined`
 */
const adjacentCellOf = (state: CommandProps['state'], direction: 1 | -1): AdjacentCell | undefined => {
  const { selection } = state
  let cellPos: number | undefined
  if (selection instanceof CellSelection) {
    const positions: number[] = []
    selection.forEachCell((_cell, pos) => {
      positions.push(pos)
    })
    cellPos = direction === 1 ? Math.max(...positions) : Math.min(...positions)
  } else {
    const depth = cellDepthAt(selection.$head)
    cellPos = depth === undefined ? undefined : selection.$head.before(depth)
  }
  if (cellPos === undefined) return undefined
  const $cell = state.doc.resolve(cellPos)
  const table = $cell.node(-1)
  if (table.type.name !== TABLE) return undefined
  const tablePos = $cell.before(-1)
  const cells = tableCellPositions(table, tablePos)
  return { table, tablePos, cellPos, target: cells[cells.indexOf(cellPos) + direction] }
}

/**
 * Tab（`direction` が 1）・Shift+Tab（-1）で、文書の順（行ごとに左から）の次・前のセルへ移り、その中身を全部選ぶ（§4.7.7）。
 * 隣のセルが無ければ（最後のセルの Tab・最初のセルの Shift+Tab）`false` で、最後のセルの Tab は `appendRowFromLastCell` が扱う。
 * セルの範囲の選択では、Tab は選んだ最後のセルの次へ、Shift+Tab は選んだ最初のセルの前へ移る（エージェント決定 / 2026-11-28 / #382）
 */
export const moveToAdjacentCell =
  (direction: 1 | -1): TiptapCommand =>
  ({ state, tr, dispatch }) => {
    const target = adjacentCellOf(state, direction)?.target
    if (target === undefined) return false
    if (dispatch !== undefined) selectCellContent(tr, target)
    return true
  }

/**
 * 最後のセルの Tab: 表の末尾に行を足して、その行の最初のセルへ移る（§4.7.7）。最後のセルでなければ `false`。
 * 行を足すのは表の形を変える操作なので、呼ぶ側（tiptap-block-keymap.ts）が表の command と同じ履歴の 1 段にする（#451）
 */
export const appendRowFromLastCell: TiptapCommand = ({ state, tr, dispatch }) => {
  const adjacent = adjacentCellOf(state, 1)
  if (adjacent === undefined || adjacent.target !== undefined) return false
  if (dispatch === undefined) return true
  const { table, tablePos, cellPos } = adjacent
  const map = TableMap.get(table)
  const context: TableContext = {
    table,
    tablePos,
    tableStart: tablePos + 1,
    map,
    rect: map.findCell(cellPos - tablePos - 1),
  }
  insertRow(tr, context, map.height)
  const newCell = cellPositionAt(tr, tablePos, map.height, 0)
  if (newCell !== undefined) selectCellContent(tr, newCell)
  return true
}
