// 初版: Codex / GPT-6.2 Sol / 2026-11-25 (#381)
//
// 表の期待値の記法（04 §4.7.1）。選択位置はセルの ID で返す。

import { isBlock, isInline } from './ast-nodes'

import type { TableBlock, TableCell } from '@tepst/platform'

type Table = TableBlock & { type: 'table' }

export type TableNotationSelection =
  | { readonly kind: 'cursor'; readonly cellId: string }
  | {
      readonly kind: 'cells'
      readonly cells: readonly string[]
      readonly anchor: string
      readonly head: string
    }

interface ParsedTable {
  readonly table: Table
  readonly selection?: TableNotationSelection
}

interface Slot {
  readonly cell: TableCell
  readonly x: number
  readonly y: number
}

const badNotation = (): never => {
  throw new Error('表の記法を読めない')
}

const rowParts = (line: string): string[] => {
  if (!line.startsWith('|') || !line.endsWith('|')) {
    return badNotation()
  }
  const matches = [...line.slice(1).matchAll(/((?:\\.|[^|\\])*)\|/gu)]
  if (matches.reduce((size, match) => size + match[0].length, 1) !== line.length) return badNotation()
  return matches.map((match) => (match[1] ?? '').trim())
}

const position = (y: number, x: number): string => `${String(y + 1)}-${String(x + 1)}`

export const readTableNotation = (notation: string): ParsedTable => {
  const lines = notation
    .trim()
    .split('\n')
    .map((line) => line.trim())
  let headerRows = 0
  let headerColumns = 0
  const slots: Slot[][] = []
  const rows: Table['rows'] = []
  const selected: string[] = []
  let cursor: string | undefined
  let anchor: string | undefined
  let head: string | undefined

  for (const line of lines) {
    if (rows.length === 0 && line.startsWith('headerRows=')) {
      headerRows = Number(line.slice('headerRows='.length))
      continue
    }
    if (rows.length === 0 && line.startsWith('headerColumns=')) {
      headerColumns = Number(line.slice('headerColumns='.length))
      continue
    }
    const y = rows.length
    const slotRow: Slot[] = []
    const cells: TableCell[] = []
    for (const [x, part] of rowParts(line).entries()) {
      if (part === '<' || part === '^') {
        const owner = part === '<' ? slotRow[x - 1] : slots[y - 1]?.[x]
        if (owner === undefined || (part === '<' && owner.y !== y)) {
          return badNotation()
        }
        if (part === '<') {
          owner.cell.colSpan = x - owner.x + 1
        } else {
          owner.cell.rowSpan = y - owner.y + 1
        }
        slotRow.push(owner)
        continue
      }
      const key = position(y, x)
      const cell: TableCell = { id: `c${key}`, children: [] }
      let value = part
      if (value.startsWith('*')) {
        if (cursor !== undefined) return badNotation()
        cursor = cell.id
        value = value.slice(1)
      } else if (value.startsWith('[') && value.endsWith(']')) {
        value = value.slice(1, -1)
        selected.push(cell.id)
        if (value.startsWith('@')) {
          if (anchor !== undefined) return badNotation()
          anchor = cell.id
          value = value.slice(1)
        } else if (value.startsWith('#')) {
          if (head !== undefined) return badNotation()
          head = cell.id
          value = value.slice(1)
        }
      }
      if (value !== '_') {
        if (value === '') return badNotation()
        cell.children.push({
          type: 'paragraph',
          id: `p${key}`,
          children: [{ type: 'text', text: value.replaceAll(/\\(.)/gu, '$1') }],
        })
      }
      cells.push(cell)
      slotRow.push({ cell, x, y })
    }
    rows.push({ id: `r${String(y + 1)}`, cells })
    slots.push(slotRow)
  }

  const width = slots[0]?.length ?? 0
  if (width === 0 || slots.some((row) => row.length !== width)) return badNotation()
  for (const [y, row] of slots.entries()) {
    for (const [x, slot] of row.entries()) {
      if (y >= slot.y + (slot.cell.rowSpan ?? 1) || x >= slot.x + (slot.cell.colSpan ?? 1)) return badNotation()
      if (slot.x === x && slot.y === y) {
        for (let dy = 0; dy < (slot.cell.rowSpan ?? 1); dy += 1) {
          for (let dx = 0; dx < (slot.cell.colSpan ?? 1); dx += 1) {
            if (slots[y + dy]?.[x + dx] !== slot) return badNotation()
          }
        }
      }
    }
  }
  const table: Table = {
    type: 'table',
    id: 't',
    ...(headerRows > 0 ? { headerRows } : {}),
    ...(headerColumns > 0 ? { headerColumns } : {}),
    rows,
  }
  const first = selected[0]
  const last = selected.at(-1)
  if (first !== undefined && last !== undefined) {
    if (cursor !== undefined) return badNotation()
    const covered = slots.flatMap((row, y) =>
      row.flatMap(({ cell }, x) => (selected.includes(cell.id) ? [{ x, y }] : [])),
    )
    const xs = covered.map(({ x }) => x)
    const ys = covered.map(({ y }) => y)
    if ((Math.max(...xs) - Math.min(...xs) + 1) * (Math.max(...ys) - Math.min(...ys) + 1) !== covered.length) {
      return badNotation()
    }
    return { table, selection: { kind: 'cells', cells: selected, anchor: anchor ?? first, head: head ?? last } }
  }
  return cursor === undefined ? { table } : { table, selection: { kind: 'cursor', cellId: cursor } }
}

const cellText = (cell: TableCell): string => {
  if (cell.children.length === 0) return '_'
  const [paragraph] = cell.children
  if (cell.children.length !== 1 || paragraph === undefined || !isBlock(paragraph, 'paragraph')) return badNotation()
  if (paragraph.align !== undefined) return badNotation()
  const [text] = paragraph.children
  if (paragraph.children.length !== 1 || text === undefined || !isInline(text, 'text')) return badNotation()
  if ((text.marks?.length ?? 0) > 0 || text.text !== text.text.trim() || text.text.includes('\n')) return badNotation()
  return text.text.replaceAll(/[|\\]/gu, '\\$&').replace(/^(?:[\u002a\u005b@#]|[<^_]$)/u, '\\$&')
}

export const writeTableNotation = ({ table, selection }: ParsedTable): string => {
  const lines: string[] = []
  if (table.headerRows) lines.push(`headerRows=${String(table.headerRows)}`)
  if (table.headerColumns) lines.push(`headerColumns=${String(table.headerColumns)}`)
  const tiles: string[][] = table.rows.map(() => [])
  for (const [y, row] of table.rows.entries()) {
    const current = tiles[y]
    if (current === undefined) return badNotation()
    let x = 0
    for (const cell of row.cells) {
      while (current[x] !== undefined) x += 1
      let text = cellText(cell)
      if (selection?.kind === 'cursor' && selection.cellId === cell.id) {
        text = `*${text}`
      } else if (selection?.kind === 'cells' && selection.cells.includes(cell.id)) {
        const isAnchor = selection.anchor === cell.id && cell.id !== selection.cells[0]
        const isHead = selection.head === cell.id && cell.id !== selection.cells.at(-1)
        const marker = isAnchor ? '@' : ''
        text = `[${isHead ? '#' : marker}${text}]`
      }
      current[x] = text
      for (let dy = 0; dy < (cell.rowSpan ?? 1); dy += 1) {
        const covered = tiles[y + dy]
        if (covered === undefined) return badNotation()
        for (let dx = 0; dx < (cell.colSpan ?? 1); dx += 1) {
          if (dx > 0 || dy > 0) covered[x + dx] = dy > 0 ? '^' : '<'
        }
      }
    }
  }
  return [...lines, ...tiles.map((row) => `| ${row.join(' | ')} |`)].join('\n')
}
