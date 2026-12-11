// 初版: Antigravity / Gemini 4 Neon / 2026-11-25 (#383)
//
// 表のセル結合・分割・見出し行/列の切り替えコマンド（04 §4.7.5・§4.7.6）。

import { Selection } from '@tiptap/pm/state'
import { CellSelection, TableMap } from '@tiptap/pm/tables'

import { isEmptyTextblock } from './tiptap-empty-blocks'
import { TABLE, TABLE_CELL, readTableNumber } from './tiptap-table'

import type { CommandProps, Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'
import type { Rect } from '@tiptap/pm/tables'

export type TableCommandName = 'mergeCells' | 'splitCell' | 'toggleHeaderRow' | 'toggleHeaderColumn'

type TiptapCommand = (props: CommandProps) => boolean

/** 選択がかかる表と、対象のセルの矩形。選択が 1 つのセルの中か、セルの範囲の選択のときだけ作る */
export interface TableContext {
  readonly table: ProseMirrorNode
  readonly tablePos: number
  readonly tableStart: number
  readonly map: TableMap
  readonly rect: Rect
}

const findCellDepth = ($pos: EditorState['selection']['$from']): number => {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === TABLE_CELL) {
      return depth
    }
  }
  return -1
}

export const findTableContext = (state: EditorState): TableContext | undefined => {
  const { selection } = state
  if (selection instanceof CellSelection) {
    const { $anchorCell, $headCell } = selection
    const table = $anchorCell.node(-1)
    if (table.type.name !== TABLE) {
      return undefined
    }
    const tablePos = $anchorCell.before(-1)
    const tableStart = tablePos + 1
    const map = TableMap.get(table)
    const anchorRect = map.findCell($anchorCell.pos - tableStart)
    const headRect = map.findCell($headCell.pos - tableStart)
    return {
      table,
      tablePos,
      tableStart,
      map,
      rect: {
        left: Math.min(anchorRect.left, headRect.left),
        top: Math.min(anchorRect.top, headRect.top),
        right: Math.max(anchorRect.right, headRect.right),
        bottom: Math.max(anchorRect.bottom, headRect.bottom),
      },
    }
  }

  const fromDepth = findCellDepth(selection.$from)
  const toDepth = findCellDepth(selection.$to)
  if (fromDepth < 2 || fromDepth !== toDepth) {
    return undefined
  }
  const fromCellPos = selection.$from.before(fromDepth)
  const toCellPos = selection.$to.before(toDepth)
  if (fromCellPos !== toCellPos) {
    return undefined
  }
  const tableDepth = fromDepth - 2
  const table = selection.$from.node(tableDepth)
  if (table.type.name !== TABLE) {
    return undefined
  }
  const tablePos = selection.$from.before(tableDepth)
  const tableStart = tablePos + 1
  const map = TableMap.get(table)
  return {
    table,
    tablePos,
    tableStart,
    map,
    rect: map.findCell(fromCellPos - tableStart),
  }
}

const cellsOverlapRectangle = (map: TableMap, rect: Rect): boolean => {
  if (rect.top > 0) {
    for (let column = rect.left; column < rect.right; column += 1) {
      if (map.map[rect.top * map.width + column] === map.map[(rect.top - 1) * map.width + column]) {
        return true
      }
    }
  }
  if (rect.bottom < map.height) {
    for (let column = rect.left; column < rect.right; column += 1) {
      if (map.map[(rect.bottom - 1) * map.width + column] === map.map[rect.bottom * map.width + column]) {
        return true
      }
    }
  }
  if (rect.left > 0) {
    for (let row = rect.top; row < rect.bottom; row += 1) {
      if (map.map[row * map.width + rect.left] === map.map[row * map.width + rect.left - 1]) {
        return true
      }
    }
  }
  if (rect.right < map.width) {
    for (let row = rect.top; row < rect.bottom; row += 1) {
      if (map.map[row * map.width + rect.right - 1] === map.map[row * map.width + rect.right]) {
        return true
      }
    }
  }
  return false
}

const mergeCells: TiptapCommand = ({ state, tr, dispatch }) => {
  if (!(state.selection instanceof CellSelection)) {
    return false
  }
  const ctx = findTableContext(state)
  if (ctx === undefined) {
    return false
  }
  if (cellsOverlapRectangle(ctx.map, ctx.rect)) {
    return false
  }
  const offsets = ctx.map.cellsInRect(ctx.rect)
  if (offsets.length <= 1) {
    return false
  }
  const headerRows = readTableNumber(ctx.table, 'headerRows', 0)
  if (ctx.rect.top < headerRows && ctx.rect.bottom > headerRows) {
    return false
  }
  if (dispatch === undefined) {
    return true
  }

  const firstOffset = offsets[0]
  if (firstOffset === undefined) {
    return false
  }
  const firstPos = ctx.tableStart + firstOffset
  const firstCell = ctx.table.nodeAt(firstOffset)
  if (firstCell === null) {
    return false
  }

  const children: ProseMirrorNode[] = []
  for (const offset of offsets) {
    const cell = ctx.table.nodeAt(offset)
    if (cell === null) continue
    cell.forEach((child) => {
      if (!isEmptyTextblock(child)) {
        children.push(child)
      }
    })
  }
  if (children.length === 0) {
    const fallback = firstCell.firstChild ?? state.schema.nodes.paragraph?.create()
    if (fallback !== undefined) {
      children.push(fallback)
    }
  }

  tr.setNodeAttribute(firstPos, 'colspan', ctx.rect.right - ctx.rect.left)
  tr.setNodeAttribute(firstPos, 'rowspan', ctx.rect.bottom - ctx.rect.top)
  tr.replaceWith(firstPos + 1, firstPos + 1 + firstCell.content.size, children)

  for (const offset of offsets.slice(1)) {
    const cell = ctx.table.nodeAt(offset)
    if (cell === null) continue
    const cellPos = ctx.tableStart + offset
    tr.delete(tr.mapping.map(cellPos), tr.mapping.map(cellPos + cell.nodeSize))
  }

  const mappedFirstPos = tr.mapping.map(firstPos)
  const mergedCell = tr.doc.nodeAt(mappedFirstPos)
  if (mergedCell !== null) {
    const endPos = mappedFirstPos + mergedCell.nodeSize - 1
    tr.setSelection(Selection.near(tr.doc.resolve(endPos), -1))
  }
  return true
}

const splitCell: TiptapCommand = ({ state, tr, dispatch }) => {
  const ctx = findTableContext(state)
  if (ctx === undefined) {
    return false
  }
  const offsets = ctx.map.cellsInRect(ctx.rect)
  const spans = offsets.flatMap((offset) => {
    const cell = ctx.table.nodeAt(offset)
    if (cell === null) return []
    const colspan = readTableNumber(cell, 'colspan', 1)
    const rowspan = readTableNumber(cell, 'rowspan', 1)
    return colspan > 1 || rowspan > 1 ? [{ offset, colspan, rowspan }] : []
  })
  if (spans.length === 0) {
    return false
  }
  const { tableCell, paragraph } = state.schema.nodes
  if (tableCell === undefined || paragraph === undefined) {
    return false
  }
  if (dispatch === undefined) {
    return true
  }

  const insertionsByRow = new Map<number, number[]>()
  for (const { offset, colspan, rowspan } of spans) {
    const cellPos = ctx.tableStart + offset
    tr.setNodeAttribute(tr.mapping.map(cellPos), 'colspan', 1)
    tr.setNodeAttribute(tr.mapping.map(cellPos), 'rowspan', 1)
    const cellRect = ctx.map.findCell(offset)
    for (let dy = 0; dy < rowspan; dy += 1) {
      const y = cellRect.top + dy
      const list = insertionsByRow.get(y) ?? []
      for (let dx = 0; dx < colspan; dx += 1) {
        if (dx === 0 && dy === 0) continue
        list.push(cellRect.left + dx)
      }
      insertionsByRow.set(y, list)
    }
  }

  ctx.table.forEach((row, rowOffset, rowIndex) => {
    const columns = insertionsByRow.get(rowIndex)
    if (columns === undefined || columns.length === 0) return
    columns.sort((a, b) => a - b)
    const rowStart = ctx.tableStart + rowOffset + 1
    const rowEnd = rowStart + row.content.size
    const existingCells: { readonly left: number; readonly pos: number }[] = []
    row.forEach((_cell, cellOffset) => {
      const cellPos = rowStart + cellOffset
      const { left } = ctx.map.findCell(cellPos - ctx.tableStart)
      existingCells.push({ left, pos: cellPos })
    })
    let cellIndex = 0
    for (const column of columns) {
      while (cellIndex < existingCells.length && (existingCells[cellIndex]?.left ?? 0) < column) {
        cellIndex += 1
      }
      const targetPos = existingCells[cellIndex]?.pos ?? rowEnd
      tr.insert(tr.mapping.map(targetPos, 1), tableCell.create(null, paragraph.create()))
    }
  })

  const firstOffset = offsets[0]
  if (firstOffset !== undefined) {
    const mappedFirstPos = tr.mapping.map(ctx.tableStart + firstOffset)
    const firstCell = tr.doc.nodeAt(mappedFirstPos)
    if (firstCell !== null) {
      const endPos = mappedFirstPos + firstCell.nodeSize - 1
      tr.setSelection(Selection.near(tr.doc.resolve(endPos), -1))
    }
  }
  return true
}

const toggleHeaderRow: TiptapCommand = ({ state, tr, dispatch }) => {
  const ctx = findTableContext(state)
  if (ctx === undefined) {
    return false
  }
  const headerRows = readTableNumber(ctx.table, 'headerRows', 0)
  if (headerRows === 0) {
    const firstRow = ctx.table.firstChild
    if (firstRow === null) {
      return false
    }
    for (let index = 0; index < firstRow.childCount; index += 1) {
      if (readTableNumber(firstRow.child(index), 'rowspan', 1) > 1) {
        return false
      }
    }
  }
  if (dispatch === undefined) {
    return true
  }
  tr.setNodeAttribute(ctx.tablePos, 'headerRows', headerRows === 0 ? 1 : 0)
  return true
}

const toggleHeaderColumn: TiptapCommand = ({ state, tr, dispatch }) => {
  const ctx = findTableContext(state)
  if (ctx === undefined) {
    return false
  }
  if (dispatch === undefined) {
    return true
  }
  const headerColumns = readTableNumber(ctx.table, 'headerColumns', 0)
  tr.setNodeAttribute(ctx.tablePos, 'headerColumns', headerColumns === 0 ? 1 : 0)
  return true
}

export const TABLE_COMMANDS: Record<TableCommandName, TiptapCommand> = {
  mergeCells,
  splitCell,
  toggleHeaderRow,
  toggleHeaderColumn,
}

export const isHeaderRowActive = (editor: Editor): boolean => {
  const ctx = findTableContext(editor.state)
  return ctx !== undefined && readTableNumber(ctx.table, 'headerRows', 0) >= 1
}

export const isHeaderColumnActive = (editor: Editor): boolean => {
  const ctx = findTableContext(editor.state)
  return ctx !== undefined && readTableNumber(ctx.table, 'headerColumns', 0) >= 1
}
