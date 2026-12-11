// 初版: Claude Code / Opus 5.5 / 2026-11-28 (#382)
//
// 表の編集のテストで共通に使う補助（04 §4.7.10）。エディタを取り付け、§4.7.1 の記法で表と選択を置き、
// 実行した後の表と選択を同じ記法で読み戻す。テストのコードだけで使う。

import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'

import { isBlock } from './ast-nodes'
import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'
import { readTableNotation, writeTableNotation } from './test-table-notation'

import type { DocStore } from './doc-store'
import type { StructuredEditor } from './structured-editor'
import type { TableNotationSelection } from './test-table-notation'
import type { BlockNode, TableBlock, TepstDocument } from '@tepst/platform'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

export type Table = TableBlock & { type: 'table' }

export interface MountedTableEditor {
  readonly store: DocStore
  readonly editor: Editor
  readonly handle: StructuredEditor
  readonly element: HTMLElement
}

const mounted: StructuredEditor[] = []

/** `afterEach` で呼ぶ。取り付けたエディタを全部外す */
export const destroyMountedEditors = (): void => {
  for (const handle of mounted.splice(0)) handle.destroy()
  window.document.body.replaceChildren()
}

export const documentWithBody = (body: BlockNode[]): TepstDocument => ({ ...createTestDocument([]), body })

export const documentWithTable = (table: Table): TepstDocument => documentWithBody([table])

/** 本文の中で最初の表。無ければ投げる */
export const firstTable = (document: TepstDocument): Table => {
  const table = document.body.find((block) => isBlock(block, 'table'))
  if (table === undefined || !isBlock(table, 'table')) {
    throw new Error('表が無い')
  }
  return table
}

/** 新しい `id` は `new-<連番>` にする（記法の補助が振った `id` と見分けるため） */
export const mountEditor = (document: TepstDocument): MountedTableEditor => {
  const store = createDocStore({ document })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  let nextId = 0
  const handle = mountStructuredEditor(element, store, {
    createBlockId: () => `new-${String(++nextId)}`,
  })
  mounted.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) {
    throw new TypeError('Tiptap のエディタが取り付けられていない')
  }
  return { store, editor, handle, element }
}

export const findCellPos = (doc: ProseMirrorNode, cellId: string): number => {
  let found = -1
  doc.descendants((node, pos) => {
    if (found >= 0) return false
    if (node.type.name === 'tableCell' && node.attrs.id === cellId) {
      found = pos
      return false
    }
    return !node.isAtom
  })
  if (found < 0) {
    throw new Error(`セル ${cellId} が見つからない`)
  }
  return found
}

/** セルの中身の末尾（記法の `*`）にカーソルを置く */
export const placeCursorAtCellEnd = (editor: Editor, cellId: string): void => {
  const cellPos = findCellPos(editor.state.doc, cellId)
  const cell = editor.state.doc.nodeAt(cellPos)
  if (cell === null) throw new Error('セルが無い')
  const endPos = cellPos + cell.nodeSize - 1
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(endPos), -1)))
}

/**
 * セルの中の、文字を打てる最初と最後の位置（最初の文字ブロックの先頭と、最後の文字ブロックの末尾）。
 * 文字ブロックが無いセルなら `undefined`
 */
export const cellTextBounds = (doc: ProseMirrorNode, cellId: string): { start: number; end: number } | undefined => {
  const cellPos = findCellPos(doc, cellId)
  const cell = doc.nodeAt(cellPos)
  if (cell === null) throw new Error('セルが無い')
  let start: number | undefined
  let end: number | undefined
  cell.descendants((node, offset) => {
    if (!node.isTextblock) return !node.isAtom
    const contentStart = cellPos + 1 + offset + 1
    start ??= contentStart
    end = contentStart + node.content.size
    return false
  })
  return start === undefined || end === undefined ? undefined : { start, end }
}

/** セルの中身の先頭（最初の文字ブロックの先頭）にカーソルを置く */
export const placeCursorAtCellStart = (editor: Editor, cellId: string): void => {
  const bounds = cellTextBounds(editor.state.doc, cellId)
  if (bounds === undefined) throw new Error('セルに文字ブロックが無い')
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, bounds.start)))
}

export const applyNotationSelection = (editor: Editor, selection: TableNotationSelection | undefined): void => {
  if (selection === undefined) return
  if (selection.kind === 'cursor') {
    placeCursorAtCellEnd(editor, selection.cellId)
    return
  }
  const anchorPos = findCellPos(editor.state.doc, selection.anchor)
  const headPos = findCellPos(editor.state.doc, selection.head)
  editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, anchorPos, headPos)))
}

/** 記法の表 1 つだけの文書を開き、記法の選択を置く */
export const mountNotation = (notation: string): MountedTableEditor & ReturnType<typeof readTableNotation> => {
  const parsed = readTableNotation(notation)
  const context = mountEditor(documentWithTable(parsed.table))
  applyNotationSelection(context.editor, parsed.selection)
  return { ...context, ...parsed }
}

/** 選択の先頭（`$from`）を含むセルの `id`。表の外なら `undefined` */
export const currentCellId = (editor: Editor): string | undefined => {
  const { $from } = editor.state.selection
  for (let depth = $from.depth; depth >= 0; depth -= 1) {
    const node = $from.node(depth)
    if (node.type.name === 'tableCell') {
      return typeof node.attrs.id === 'string' ? node.attrs.id : undefined
    }
  }
  return undefined
}

/** いまの選択を、記法の選択（セルの `id`）で表す。セルの外なら `undefined` */
export const notationSelectionOf = (editor: Editor): TableNotationSelection | undefined => {
  const { selection } = editor.state
  if (selection instanceof CellSelection) {
    const cells: string[] = []
    selection.forEachCell((cell) => {
      if (typeof cell.attrs.id === 'string') cells.push(cell.attrs.id)
    })
    const anchor: unknown = selection.$anchorCell.nodeAfter?.attrs.id
    const head: unknown = selection.$headCell.nodeAfter?.attrs.id
    if (typeof anchor !== 'string' || typeof head !== 'string') return undefined
    return { kind: 'cells', cells, anchor, head }
  }
  const cellId = currentCellId(editor)
  return cellId === undefined ? undefined : { kind: 'cursor', cellId }
}

/** 通知待ちの変更を流し、AST の最初の表と、いまの選択を記法で書く */
export const notationOf = ({ store, editor }: Pick<MountedTableEditor, 'store' | 'editor'>): string => {
  store.flush()
  const table = firstTable(store.getSnapshot().document)
  const selection = notationSelectionOf(editor)
  return writeTableNotation(selection === undefined ? { table } : { table, selection })
}

/** 記法の行の並びを、`writeTableNotation` と同じ空白で書き直す（期待値を見やすく書くため） */
export const notation = (...lines: string[]): string => writeTableNotation(readTableNotation(lines.join('\n')))

/**
 * 表をマス目にする。各マスに、そのマスを覆うセルの `id` を入れる（05 §2 の置き方）。
 * テストのオラクルが使う。形の正しい表だけを渡す
 */
export const tableGrid = (table: TableBlock): string[][] => {
  const grid: string[][] = table.rows.map(() => [])
  for (const [y, row] of table.rows.entries()) {
    let x = 0
    for (const cell of row.cells) {
      while (grid[y]?.[x] !== undefined) x += 1
      for (let dy = 0; dy < (cell.rowSpan ?? 1); dy += 1) {
        const covered = grid[y + dy]
        if (covered === undefined) throw new Error('表の下にはみ出すセル')
        for (let dx = 0; dx < (cell.colSpan ?? 1); dx += 1) {
          covered[x + dx] = cell.id
        }
      }
      x += cell.colSpan ?? 1
    }
  }
  return grid
}

/** 表の全部のセルを、`id` から引けるようにする */
export const cellsById = (table: TableBlock): ReadonlyMap<string, TableBlock['rows'][number]['cells'][number]> =>
  new Map(table.rows.flatMap((row) => row.cells.map((cell) => [cell.id, cell] as const)))
