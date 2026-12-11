// 初版: Codex / GPT-6.2 Sol / 2026-11-25 (#381)

import { getSchema } from '@tiptap/core'
import { EditorState } from '@tiptap/pm/state'
import { TableMap } from '@tiptap/pm/tables'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { malformedTableArbitrary, tableArbitrary } from './test-arbitraries'
import { createTestDocument } from './test-document'
import { readTableNotation, writeTableNotation } from './test-table-notation'
import { TABLE_SHAPES, hasValidShape } from './test-table-shapes'
import { createTepstExtensions, fromProseMirror, normalizeDocument, toProseMirrorContent } from './tiptap-adapter'

import type { TableShapeFixture } from './test-table-shapes'
import type { TepstDocument } from '@tepst/platform'

type Shape = TableShapeFixture
const shapes = TABLE_SHAPES

const schema = getSchema(createTepstExtensions(() => 'schema-id'))
const documentWithTable = (table: TableShapeFixture['table']): TepstDocument => ({
  ...createTestDocument([]),
  body: [table],
})

const toNode = (document: TepstDocument) => {
  const node = schema.nodeFromJSON(toProseMirrorContent(document))
  node.check()
  return node
}
const roundTrip = (document: TepstDocument): TepstDocument => fromProseMirror(toNode(document), document)

const isTable = (block: TepstDocument['body'][number]): block is TableShapeFixture['table'] => block.type === 'table'

describe('表のアダプタ', () => {
  it.each(shapes)('Rust の標本 $name とオラクルの判定が一致する', ({ table, valid: isValid }) => {
    expect(hasValidShape(table)).toBe(isValid)
  })

  it.each(shapes.filter((shape) => shape.valid && shape.canonical !== false))(
    'Rust が読める正規形 $name を編集できる表として往復する',
    ({ table }) => {
      const document = documentWithTable(table)
      const pmTable = toNode(document).firstChild
      expect(pmTable?.type.name).toBe('table')
      if (pmTable === null) {
        throw new Error('表が無い')
      }
      expect(TableMap.get(pmTable).width).toBeGreaterThan(0)
      expect(roundTrip(document)).toEqual(document)
    },
  )

  it.each(shapes.filter((shape) => !shape.valid || shape.canonical === false))(
    '標本 $name を内容を保って正規化する',
    ({ table }) => {
      const normalized = roundTrip(documentWithTable(table))
      const result = normalized.body.find(isTable)
      const original = table.rows.flatMap(({ cells }) => cells)
      if (original.length === 0) {
        expect(result).toBeUndefined()
        return
      }
      if (result === undefined) {
        throw new Error('表が無い')
      }
      expect(hasValidShape(result)).toBe(true)
      expect(result.rows.flatMap(({ cells }) => cells.map(({ id }) => id))).toEqual(
        expect.arrayContaining(original.map(({ id }) => id)),
      )
      expect(roundTrip(normalized)).toEqual(normalized)
    },
  )

  it('行列数・見出し・中身が異なる正規形を文書に入れて往復する', () => {
    fc.assert(
      fc.property(tableArbitrary, (table) => {
        const normalized = normalizeDocument(documentWithTable(table))
        expect(toNode(normalized).firstChild?.type.name).toBe('table')
        expect(roundTrip(normalized)).toEqual(normalized)
      }),
    )
  }, 15_000)

  it('不正な表を直すと有効になり、二度目に変わらない', () => {
    fc.assert(
      fc.property(malformedTableArbitrary, (table) => {
        expect(hasValidShape(table)).toBe(false)
        const normalized = normalizeDocument(documentWithTable(table))
        const result = normalized.body.find(isTable)
        if (table.rows.some(({ cells }) => cells.length > 0)) {
          expect(result).toBeDefined()
          expect(result !== undefined && hasValidShape(result)).toBe(true)
        } else {
          expect(result).toBeUndefined()
        }
        expect(normalizeDocument(normalized)).toEqual(normalized)
        expect(roundTrip(normalized)).toEqual(normalized)
      }),
    )
  }, 15_000)

  it('仕様の例の結合・カーソル・見出しを記法と AST で表す', () => {
    const notation = ['headerRows=1', '| A | B | C |', '| a | < | c |', '| ^ | ^ | f |', '| *g | h | _ |'].join('\n')
    const parsed = readTableNotation(notation)
    expect(parsed.table.rows[1]?.cells[0]).toMatchObject({ id: 'c2-1', colSpan: 2, rowSpan: 2 })
    expect(parsed.selection).toEqual({ kind: 'cursor', cellId: 'c4-1' })
    expect(roundTrip(documentWithTable(parsed.table))).toEqual(documentWithTable(parsed.table))
    expect(writeTableNotation(parsed)).toEqual(notation)
  })

  it('記法は向きのある範囲選択と、セル内の特殊文字を往復する', () => {
    const notation = String.raw`| [#\|] | [\_] |
| [\\] | [@\*] |`
    const parsed = readTableNotation(notation)
    expect(parsed.selection).toEqual({
      kind: 'cells',
      cells: ['c1-1', 'c1-2', 'c2-1', 'c2-2'],
      anchor: 'c2-2',
      head: 'c1-1',
    })
    expect(writeTableNotation(parsed)).toEqual(notation)
    expect(() => readTableNotation('| a | < |\n| ^ | b |')).toThrow()
  })

  it('記法に表せないマークと配置を持つ段落は AST で比べる', () => {
    for (const paragraph of [
      { type: 'paragraph', id: 'p1-1', children: [{ type: 'text', text: 'a', marks: ['bold'] }] },
      { type: 'paragraph', id: 'p1-1', align: 'right', children: [{ type: 'text', text: 'a' }] },
    ]) {
      const table: Shape['table'] = {
        type: 'table',
        id: 't',
        rows: [{ id: 'r1', cells: [{ id: 'c1-1', children: [paragraph] }] }],
      }
      expect(() => writeTableNotation({ table })).toThrow()
    }
  })

  it('セル内の表を atom にし、壊れた形だけを直す', () => {
    const nested = {
      type: 'table' as const,
      id: 'inner',
      rows: [
        { id: 'ir1', cells: [{ id: 'ic1', children: [{ type: 'paragraph', id: 'empty', children: [] }] }] },
        { id: 'ir2', cells: [] },
      ],
    }
    const outer = documentWithTable({
      type: 'table',
      id: 'outer',
      rows: [
        {
          id: 'r',
          cells: [
            {
              id: 'c',
              children: [nested, { type: 'table', id: 'removed', rows: [] }],
            },
          ],
        },
      ],
    })
    const node = toNode(outer)
    const cell = node.firstChild?.firstChild?.firstChild
    expect(cell?.childCount).toBe(1)
    expect(cell?.firstChild?.type.name).toBe('tepstAtomBlock')
    const inner = fromProseMirror(node, outer).body.find(isTable)?.rows[0]?.cells[0]?.children.find(isTable)
    expect(inner !== undefined && hasValidShape(inner)).toBe(true)
    expect(inner?.rows[0]?.cells[0]?.children).toEqual(nested.rows[0]?.cells[0]?.children)
  })

  it('transaction プラグインを通らない PM の表も書き出す前に直す', () => {
    const document = documentWithTable(readTableNotation('| a | b |\n| c | d |').table)
    const state = EditorState.create({ doc: toNode(document) })
    let changed = state.tr
    state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell' && node.attrs.id === 'c2-1') {
        changed = changed.setNodeAttribute(pos, 'colspan', 0)
      }
    })
    expect(fromProseMirror(changed.doc, document)).toEqual(document)
  })

  it('空セルの段落は読込時に新しい ID を持ち、AST に出ない', () => {
    const document = documentWithTable({
      type: 'table',
      id: 't',
      rows: [{ id: 'r', cells: [{ id: 'c', children: [] }] }],
    })
    const firstRead = toNode(document)
    const secondRead = toNode(document)
    const paragraph = (doc: typeof firstRead) => doc.firstChild?.firstChild?.firstChild?.firstChild
    expect(paragraph(firstRead)?.type.name).toBe('paragraph')
    expect(paragraph(firstRead)?.attrs.id).toEqual(expect.any(String))
    expect(paragraph(firstRead)?.attrs.id).not.toEqual(paragraph(secondRead)?.attrs.id)
    expect(fromProseMirror(firstRead, document)).toEqual(document)
    expect(fromProseMirror(secondRead, document)).toEqual(document)
  })
})
