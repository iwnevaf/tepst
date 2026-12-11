// @vitest-environment happy-dom
// 初版: Claude Code / Opus 5.5 / 2026-12-01 (#499)

import fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vitest'

import { tableArbitrary } from './test-arbitraries'
import {
  destroyMountedEditors,
  documentWithBody,
  documentWithTable,
  firstTable,
  mountEditor,
  mountNotation,
  notation,
  tableGrid,
} from './test-table-editor'
import { TABLE_SHAPES } from './test-table-shapes'
import { normalizeDocument } from './tiptap-adapter'

import type { MountedTableEditor, Table } from './test-table-editor'
import type { TableBlock } from '@tepst/platform'

const HEADER_CELL = 'td.tepst-table-cell--header'

afterEach(destroyMountedEditors)

/** 見出しの印が付いたセルの `id`（文書の順） */
const headerCellIds = ({ editor, element }: Pick<MountedTableEditor, 'editor' | 'element'>): string[] => {
  const marked = new Set(element.querySelectorAll(HEADER_CELL))
  const ids: string[] = []
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== 'tableCell') return !node.isAtom
    const dom = editor.view.nodeDOM(pos)
    const id: unknown = node.attrs.id
    if (dom instanceof Element && marked.has(dom) && typeof id === 'string') ids.push(id)
    return false
  })
  return ids
}

/** 組版（tepst-convert の emit/table.rs）と同じ規則で、マス目から見出しのセルを求めるオラクル */
const expectedHeaderCellIds = (table: TableBlock): string[] => {
  const grid = tableGrid(table)
  return table.rows.flatMap(({ cells }, y) =>
    cells
      .filter(({ id }) => y < (table.headerRows ?? 0) || (grid[y]?.indexOf(id) ?? 0) < (table.headerColumns ?? 0))
      .map(({ id }) => id),
  )
}

const isTable = (block: { type: string }): block is Table => block.type === 'table'

describe('見出しのセルの印（04 §4.7.2）', () => {
  it('見出しの無い表には付けない', () => {
    expect(headerCellIds(mountNotation(notation('| a | b |', '| c | d |')))).toEqual([])
  })

  it('見出し行と見出し列のセルに付ける', () => {
    const context = mountNotation(notation('headerRows=1', 'headerColumns=1', '| a | b |', '| c | d |'))
    expect(headerCellIds(context)).toEqual(['c1-1', 'c1-2', 'c2-1'])
  })

  it('縦の結合でセルの並びと列の位置がずれる行でも、見出し列は列の位置で決める', () => {
    const context = mountNotation(notation('headerColumns=1', '| a | b |', '| ^ | d |', '| e | f |'))
    expect(headerCellIds(context)).toEqual(['c1-1', 'c3-1'])
  })

  it('見出し列の外へ伸びる横の結合は、始まりの列で決める', () => {
    const context = mountNotation(notation('headerColumns=2', '| a | b | c |', '| d | < | e |', '| f | g | < |'))
    expect(headerCellIds(context)).toEqual(['c1-1', 'c1-2', 'c2-1', 'c3-1', 'c3-2'])
  })

  it('形と見出しの数によらず、組版と同じセルに付ける', () => {
    fc.assert(
      fc.property(tableArbitrary, (block) => {
        const table = normalizeDocument(documentWithTable(block)).body.find(isTable)
        if (table === undefined) return
        const context = mountEditor(documentWithTable(table))
        expect(headerCellIds(context)).toEqual(expectedHeaderCellIds(table))
        destroyMountedEditors()
      }),
      { numRuns: 50 },
    )
  })

  it('引用の中の表と、2 つ目の表にも付ける', () => {
    const table = (id: string): Table => ({
      type: 'table',
      id,
      headerRows: 1,
      rows: [{ id: `${id}-r`, cells: [{ id: `${id}-c`, children: [] }] }],
    })
    const context = mountEditor(
      documentWithBody([{ type: 'blockquote', id: 'q', children: [table('t1')] }, table('t2')]),
    )
    expect(headerCellIds(context)).toEqual(['t1-c', 't2-c'])
  })

  it('列の数が巨大な結合でも、列の数だけのメモリを使わずに付ける', () => {
    const context = mountEditor(
      documentWithTable({
        type: 'table',
        id: 't',
        headerColumns: 1,
        rows: [
          {
            id: 'r',
            cells: [
              { id: 'a', colSpan: 4_000_000_000, children: [] },
              { id: 'b', children: [] },
            ],
          },
        ],
      }),
    )
    expect(headerCellIds(context)).toEqual(['a'])
  })
})

describe('標本の表の見出しのセルの印', () => {
  it.each(TABLE_SHAPES.filter((shape) => shape.valid && shape.canonical !== false))(
    '$name で組版と同じセルに付ける',
    ({ table }) => {
      expect(headerCellIds(mountEditor(documentWithTable(table)))).toEqual(expectedHeaderCellIds(table))
    },
  )
})

describe('編集の後の見出しのセルの印', () => {
  const expectInSync = (context: MountedTableEditor): string[] => {
    context.store.flush()
    const ids = headerCellIds(context)
    expect(ids).toEqual(expectedHeaderCellIds(firstTable(context.store.getSnapshot().document)))
    return ids
  }

  it.each([
    'toggleHeaderRow',
    'toggleHeaderColumn',
    'addRowBefore',
    'addRowAfter',
    'addColumnBefore',
    'addColumnAfter',
    'deleteRow',
    'deleteColumn',
  ] as const)('%s の後と、その Undo・Redo の後も合う', (command) => {
    const context = mountNotation(notation('headerRows=1', 'headerColumns=1', '| *a | b |', '| c | d |'))
    const before = expectInSync(context)
    expect(context.handle.runCommand(command)).toBe(true)
    const after = expectInSync(context)
    expect(after).not.toEqual(before)
    context.store.undo()
    expect(expectInSync(context)).toEqual(before)
    context.store.redo()
    expect(expectInSync(context)).toEqual(after)
  })

  it.each([
    ['縦', notation('headerColumns=1', '| [a] | b |', '| [c] | d |'), ['c1-1'], 2],
    ['横（見出し行の中）', notation('headerRows=1', '| [a] | [b] |', '| c | d |'), ['c1-1'], 2],
    ['横（見出し列から本文の列へ）', notation('headerColumns=1', '| [a] | [b] |', '| c | d |'), ['c1-1', 'c2-1'], 2],
  ] as const)('%sの結合と分割の後と、その Undo・Redo の後も合う', (_name, before, merged, splitCount) => {
    const context = mountNotation(before)
    const initial = expectInSync(context)
    expect(context.handle.runCommand('mergeCells')).toBe(true)
    expect(expectInSync(context)).toEqual(merged)
    expect(context.handle.runCommand('splitCell')).toBe(true)
    const split = expectInSync(context)
    expect(split).toHaveLength(splitCount)
    context.store.undo()
    expect(expectInSync(context)).toEqual(merged)
    context.store.undo()
    expect(expectInSync(context)).toEqual(initial)
    context.store.redo()
    expect(expectInSync(context)).toEqual(merged)
    context.store.redo()
    expect(expectInSync(context)).toEqual(split)
  })

  it('文字を打っても、表の前にブロックが増えても残る', () => {
    const context = mountNotation(notation('headerRows=1', '| *a | b |', '| c | d |'))
    context.editor.commands.insertContent('x')
    expect(expectInSync(context)).toEqual(['c1-1', 'c1-2'])
    const { state, view, schema } = context.editor
    const { paragraph } = schema.nodes
    if (paragraph === undefined) throw new Error('段落が無い')
    view.dispatch(state.tr.insert(0, paragraph.create(null, schema.text('前'))))
    expect(expectInSync(context)).toEqual(['c1-1', 'c1-2'])
  })

  it('セルの範囲の選択の印と両方付く', () => {
    const context = mountNotation(notation('headerRows=1', '| [a] | [b] |', '| c | d |'))
    expect(context.element.querySelectorAll(`${HEADER_CELL}.tepst-table-cell--selected`)).toHaveLength(2)
  })

  it('コピーの HTML と保存する文書には入らない', () => {
    const context = mountNotation(notation('headerRows=1', '| a | b |', '| c | d |'))
    const { doc } = context.editor.state
    const { dom } = context.editor.view.serializeForClipboard(doc.slice(0, doc.content.size))
    expect(dom.innerHTML).toContain('<td')
    expect(dom.innerHTML).not.toContain('tepst-table-cell--header')
    expect(JSON.stringify(context.store.getSnapshot().document)).not.toContain('tepst-table-cell--header')
  })
})
