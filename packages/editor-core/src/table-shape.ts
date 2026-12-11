// 初版: Codex / GPT-6.2 Sol / 2026-11-25 (#381)

import type { TableBlock, TableCell } from '@tepst/platform'

interface VerticalSpan {
  readonly start: number
  readonly end: number
  readonly endRow: number
}

const boundedInteger = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.max(min, Math.min(Math.trunc(value), max)) : min

/** 04 §4.7.4 の手順でセルを配置する。足りないセルはこの段階では作らない。 */
const planTableShape = (table: TableBlock) => {
  const headerRows = boundedInteger(table.headerRows ?? 0, 0, table.rows.length)
  let vertical: VerticalSpan[] = []
  let width = 0
  const placements = table.rows.map((row, rowIndex) => {
    vertical = vertical.filter((span) => span.endRow > rowIndex).sort((a, b) => a.start - b.start)
    const added: VerticalSpan[] = []
    let covered = vertical.reduce((sum, span) => sum + span.end - span.start, 0)
    let column = 0
    let nextSpan = 0
    const rowLimit = rowIndex < headerRows ? headerRows : table.rows.length
    const columns: number[] = []
    const cells = row.cells.map((cell): TableCell => {
      let obstruction = vertical[nextSpan]
      while (obstruction?.start === column) {
        column = obstruction.end
        nextSpan += 1
        obstruction = vertical[nextSpan]
      }
      const available = (obstruction?.start ?? Number.POSITIVE_INFINITY) - column
      const colSpan = boundedInteger(cell.colSpan ?? 1, 1, Math.min(available, 0xff_ff_ff_ff))
      const rowSpan = boundedInteger(cell.rowSpan ?? 1, 1, rowLimit - rowIndex)
      const end = column + colSpan
      columns.push(column)
      if (rowSpan > 1) {
        added.push({ start: column, end, endRow: rowIndex + rowSpan })
      }
      column = end
      covered += colSpan
      return {
        id: cell.id,
        ...(colSpan > 1 ? { colSpan } : {}),
        ...(rowSpan > 1 ? { rowSpan } : {}),
        children: cell.children,
      }
    })
    width = Math.max(width, column, vertical.at(-1)?.end ?? 0)
    vertical = vertical.concat(added)
    return { row, cells, columns, covered }
  })
  const headerColumns = boundedInteger(table.headerColumns ?? 0, 0, Math.min(width, 0xff_ff_ff_ff))
  return {
    width,
    headerRows,
    headerColumns,
    rows: placements.map(({ row, cells, columns, covered }) => ({
      id: row.id,
      cells,
      columns,
      missing: width - covered,
    })),
  }
}

/** 補正やセルの追加が必要なら、外から受け取った AST の表としては無効。 */
export const isAstTableShape = (table: TableBlock): boolean => {
  const plan = planTableShape(table)
  return (
    plan.width > 0 &&
    plan.headerRows === (table.headerRows ?? 0) &&
    plan.headerColumns === (table.headerColumns ?? 0) &&
    plan.rows.every((row, index) => {
      const original = table.rows[index]
      return (
        row.missing === 0 &&
        original !== undefined &&
        row.cells.every((cell, cellIndex) => {
          const before = original.cells[cellIndex]
          return (
            before !== undefined &&
            (cell.colSpan ?? 1) === (before.colSpan ?? 1) &&
            (cell.rowSpan ?? 1) === (before.rowSpan ?? 1)
          )
        })
      )
    })
  )
}

/** 入力の受け入れ前に、補正で作るセルの個数だけを調べる。 */
export const tableRepairCellCount = (table: TableBlock): number =>
  planTableShape(table).rows.reduce((total, row) => total + row.missing, 0)

/**
 * 行ごとに、見出しのセル（見出し行にあるか、始まりの列が見出し列にあるセル）かどうかを並べる。組版（tepst-convert の
 * `emit/table.rs`）と同じ規則。`TableMap` はマスの数だけの配列を作るので、巨大な結合（#170）があっても使えるように使わない
 */
export const tableHeaderCells = (table: TableBlock): boolean[][] => {
  const { headerRows, headerColumns, rows } = planTableShape(table)
  return rows.map(({ columns }, rowIndex) => columns.map((column) => rowIndex < headerRows || column < headerColumns))
}

/** 04 §4.7.4 の順で表を直す。セルとその内容は残し、不足する分だけ末尾に補う。 */
export const normalizeTableShape = (table: TableBlock, createId: () => string): TableBlock | undefined => {
  const plan = planTableShape(table)
  if (plan.width === 0) {
    return undefined
  }

  const { headerRows, headerColumns } = plan
  const rows = plan.rows.map(({ id, cells, missing }) => {
    for (let index = 0; index < missing; index += 1) {
      cells.push({ id: createId(), children: [] })
    }
    return { id, cells }
  })
  return {
    id: table.id,
    ...(headerRows > 0 ? { headerRows } : {}),
    ...(headerColumns > 0 ? { headerColumns } : {}),
    rows,
  }
}

// 同じ AST は読み込み・保存・保存済みとの比較で繰り返し使う。不足セルの ID をその表に結びつける。
// セルに表示するだけの空段落は、この ID の共有の対象に含まない（04 §4.7.3）。
const astRepairIds = new WeakMap<TableBlock, string[]>()

export const normalizeAstTableShape = (table: TableBlock, createId: () => string): TableBlock | undefined => {
  let next = 0
  return normalizeTableShape(table, () => {
    let ids = astRepairIds.get(table)
    if (ids === undefined) {
      ids = []
      astRepairIds.set(table, ids)
    }
    const id = ids[next] ?? createId()
    ids[next] = id
    next += 1
    return id
  })
}
