/// <reference types="node" />
// 初版: Antigravity / Gemini 4 Neon / 2026-11-26 (#383)
//
// 表の形の標本（crates/tepst-model/tests/fixtures/table-shapes.json）の読み込みと、
// 05 §2 の形の検査をテスト専用のオラクルとして共通化する（04 §4.7.10）。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { TableBlock } from '@tepst/platform'

export interface TableShapeFixture {
  readonly name: string
  readonly valid: boolean
  readonly canonical?: boolean
  readonly table: TableBlock & { type: 'table' }
}

const currentDir = import.meta.url.startsWith('file:')
  ? dirname(fileURLToPath(import.meta.url))
  : resolve(process.cwd(), 'src')

const fixturePath = resolve(currentDir, '../../../crates/tepst-model/tests/fixtures/table-shapes.json')

export const TABLE_SHAPES = JSON.parse(readFileSync(fixturePath, 'utf8')) as readonly TableShapeFixture[]

/** 05 §2 の検査を、テスト専用の占有マスで行う */
export const hasValidShape = ({ rows, headerRows = 0, headerColumns = 0 }: TableBlock): boolean => {
  const width = rows[0]?.cells.reduce((sum, cell) => sum + (cell.colSpan ?? 1), 0) ?? 0
  if (width === 0 || headerRows > rows.length || headerColumns > width) {
    return false
  }
  const occupied = rows.map(() => new Set<number>())
  for (const [y, row] of rows.entries()) {
    const current = occupied[y]
    if (current === undefined) {
      return false
    }
    let x = 0
    for (const { colSpan = 1, rowSpan = 1 } of row.cells) {
      while (current.has(x)) {
        x += 1
      }
      if (
        colSpan < 1 ||
        rowSpan < 1 ||
        x + colSpan > width ||
        y + rowSpan > (y < headerRows ? headerRows : rows.length)
      ) {
        return false
      }
      for (const covered of occupied.slice(y, y + rowSpan)) {
        for (let column = x; column < x + colSpan; column += 1) {
          if (covered.has(column)) {
            return false
          }
          covered.add(column)
        }
      }
    }
    if (current.size !== width) {
      return false
    }
  }
  return true
}
