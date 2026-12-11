// 初版: Codex / GPT-6.2 Sol / 2026-11-25 (#381)

import { Extension, Node } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'

import { normalizeTableShape, tableRepairCellCount } from './table-shape'
import { keepInputRuleUndoable, nodeHtmlSpec, readAttr } from './tiptap-schema'

import type { TableBlock } from '@tepst/platform'
import type { AnyExtension, Attribute } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Selection, Transaction } from '@tiptap/pm/state'

export const TABLE = 'table'
export const TABLE_ROW = 'tableRow'
export const TABLE_CELL = 'tableCell'

const tableRoles: ReadonlyMap<string, string> = new Map([
  [TABLE, 'table'],
  [TABLE_ROW, 'row'],
  [TABLE_CELL, 'cell'],
])

const tableRoleExtension = Extension.create({
  name: 'tepstTableRole',
  extendNodeSchema: (extension) => {
    const role = tableRoles.get(extension.name)
    return role === undefined ? {} : { tableRole: role }
  },
})

const tableRows = (table: Element): Element[] =>
  Array.from(table.children).flatMap((child) => {
    if (child.localName === 'tr') return [child]
    if (child.localName === 'thead' || child.localName === 'tbody' || child.localName === 'tfoot') {
      return Array.from(child.children).filter((row) => row.localName === 'tr')
    }
    return []
  })

const rowCells = (row: Element): Element[] =>
  Array.from(row.children).filter((cell) => cell.localName === 'td' || cell.localName === 'th')

const leadingHeaderRows = (table: Element): number => {
  let count = 0
  for (const row of tableRows(table)) {
    const cells = rowCells(row)
    if (
      row.parentElement?.localName !== 'thead' &&
      (cells.length === 0 || cells.some((cell) => cell.localName !== 'th'))
    ) {
      break
    }
    count += 1
  }
  return count
}

/** 外部 HTML のセル内の表は、セルを読む順で通常のブロックに展開する（04 §4.7.9）。 */
export const flattenNestedTableHtml = (html: string, document: Document): string => {
  if (!/<table[\s/>]/iu.test(html)) return html
  const template = document.createElement('template')
  template.innerHTML = html
  const nested = Array.from(template.content.querySelectorAll('td table, th table')).reverse()
  if (nested.length === 0) return html
  for (const table of nested) {
    const blocks = document.createDocumentFragment()
    for (const row of tableRows(table)) {
      for (const cell of rowCells(row)) {
        const block = document.createElement('div')
        while (cell.firstChild !== null) block.append(cell.firstChild)
        blocks.append(block)
      }
    }
    table.replaceWith(blocks)
  }
  return template.innerHTML
}

const tableHeaderAttribute = (key: 'headerRows' | 'headerColumns'): Partial<Attribute> => {
  const name = key === 'headerRows' ? 'data-tepst-header-rows' : 'data-tepst-header-columns'
  return {
    default: 0,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Tiptap の属性設定の名前
    parseHTML: (element) => {
      const value = element.getAttribute(name)
      if (value !== null && /^\d+$/u.test(value)) return Number(value)
      return key === 'headerRows' ? leadingHeaderRows(element) : 0
    },
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Tiptap の属性設定の名前
    renderHTML: (attrs) => {
      const count: unknown = attrs[key]
      return typeof count === 'number' && count > 0 ? { [name]: String(count) } : {}
    },
  }
}

export const tableExtensions = (idAttribute: () => Record<string, Partial<Attribute>>): AnyExtension[] => [
  tableRoleExtension,
  Node.create({
    name: TABLE,
    group: 'block',
    content: 'tableRow+',
    isolating: true,
    addAttributes: () => ({
      ...idAttribute(),
      headerRows: tableHeaderAttribute('headerRows'),
      headerColumns: tableHeaderAttribute('headerColumns'),
    }),
    ...nodeHtmlSpec(
      () => [{ tag: 'table' }],
      (props) => ['table', props.HTMLAttributes, ['tbody', 0]],
    ),
  }),
  Node.create({
    name: TABLE_ROW,
    content: 'tableCell*',
    addAttributes: idAttribute,
    ...nodeHtmlSpec(
      () => [{ tag: 'tr' }],
      () => ['tr', 0],
    ),
  }),
  Node.create({
    name: TABLE_CELL,
    content: 'block+',
    isolating: true,
    addAttributes: () => ({
      ...idAttribute(),
      colspan: { default: 1 },
      rowspan: { default: 1 },
    }),
    ...nodeHtmlSpec(
      () => [{ tag: 'td' }, { tag: 'th' }],
      (props) => ['td', props.HTMLAttributes, 0],
    ),
  }),
]

export const readTableNumber = (node: ProseMirrorNode, name: string, fallback: number): number => {
  const value = readAttr(node, name)
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof number === 'number' ? number : fallback
}

/**
 * セルの範囲の選択を、`tr` の後の文書の同じ起点と終点のセルに置き直す。`selection` は `tr` の前の選択。
 * transaction の選択の写し方（prosemirror-tables の `CellSelection.map`）は、表のノードが変わると、行・列の全部を選んだ選択の起点と終点を
 * 行・列の端のセルに置き直し、縦や横に結合したセルがあると、選んでいなかった行・列まで選択を広げる。`id` を振る・形を直すといった
 * 後から足す transaction でも選択が変わらないよう、起点と終点のセルから作り直す（#382）
 */
export const keepCellSelection = (tr: Transaction, selection: Selection): void => {
  if (!(selection instanceof CellSelection)) return
  const anchor = tr.mapping.map(selection.$anchorCell.pos)
  const head = tr.mapping.map(selection.$headCell.pos)
  const isCell = (pos: number): boolean => tr.doc.nodeAt(pos)?.type.name === TABLE_CELL
  if (isCell(anchor) && isCell(head) && tr.doc.resolve(anchor).before(-1) === tr.doc.resolve(head).before(-1)) {
    tr.setSelection(CellSelection.create(tr.doc, anchor, head))
  }
}

/** 表の形だけを AST の形で読む（`id` と中身は空にする） */
export const tableShapeOf = (table: ProseMirrorNode): TableBlock => {
  const rows: TableBlock['rows'] = []
  table.forEach((row) => {
    const cells: TableBlock['rows'][number]['cells'] = []
    row.forEach((cell) => {
      cells.push({
        id: '',
        colSpan: readTableNumber(cell, 'colspan', 1),
        rowSpan: readTableNumber(cell, 'rowspan', 1),
        children: [],
      })
    })
    rows.push({ id: '', cells })
  })
  return {
    id: '',
    headerRows: readTableNumber(table, 'headerRows', 0),
    headerColumns: readTableNumber(table, 'headerColumns', 0),
    rows,
  }
}

const setNumber = (tr: Transaction, node: ProseMirrorNode, pos: number, name: string, value: number): void => {
  if (readAttr(node, name) !== value) {
    tr.setNodeAttribute(tr.mapping.map(pos), name, value)
  }
}

const repairTable = (tr: Transaction, table: ProseMirrorNode, pos: number, createId: () => string): void => {
  const shape = normalizeTableShape(tableShapeOf(table), createId)
  if (shape === undefined) {
    tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + table.nodeSize))
    return
  }

  setNumber(tr, table, pos, 'headerRows', shape.headerRows ?? 0)
  setNumber(tr, table, pos, 'headerColumns', shape.headerColumns ?? 0)
  const { tableCell, paragraph } = table.type.schema.nodes
  if (tableCell === undefined || paragraph === undefined) {
    return
  }

  table.forEach((row, rowOffset, rowIndex) => {
    const normalized = shape.rows[rowIndex]
    if (normalized === undefined) {
      return
    }
    const rowPos = pos + 1 + rowOffset
    row.forEach((cell, cellOffset, cellIndex) => {
      const fixed = normalized.cells[cellIndex]
      const cellPos = rowPos + 1 + cellOffset
      setNumber(tr, cell, cellPos, 'colspan', fixed?.colSpan ?? 1)
      setNumber(tr, cell, cellPos, 'rowspan', fixed?.rowSpan ?? 1)
    })
    const added = normalized.cells
      .slice(row.childCount)
      .map(({ id }) => tableCell.create({ id }, paragraph.create({ id: createId() })))
    if (added.length > 0) {
      tr.insert(tr.mapping.map(rowPos + 1 + row.content.size), added)
    }
  })
}

// 同期処理で生成する補正セルの予算。すでにある行・セル・結合幅には上限を設けない（#170）。
const MAX_REPAIR_CELLS = 4096

// PM のノードは永続データなので、位置が動いても同じ表の見積もりは再利用できる。
const repairCellCounts = new WeakMap<ProseMirrorNode, number>()

export type TableChangeRejection = 'nested-table' | 'too-many-repair-cells'

const checkTableChange = (doc: ProseMirrorNode): TableChangeRejection | undefined => {
  let remaining = MAX_REPAIR_CELLS
  // 文書順でたどるので、最後に見たセルの終端より前なら、そのセルの中にいる。
  let cellEnd = -1
  let rejected: TableChangeRejection | undefined
  doc.descendants((node, pos) => {
    if (rejected !== undefined || node.isAtom || node.isTextblock) return false
    if (node.type.name === TABLE_CELL) {
      cellEnd = pos + node.nodeSize
    }
    if (node.type.name === TABLE) {
      if (pos < cellEnd) {
        rejected = 'nested-table'
        return false
      }
      let count = repairCellCounts.get(node)
      if (count === undefined) {
        count = tableRepairCellCount(tableShapeOf(node))
        repairCellCounts.set(node, count)
      }
      remaining -= count
      if (remaining < 0) {
        rejected = 'too-many-repair-cells'
        return false
      }
    }
    return true
  })
  return rejected
}

/** 表を直す。属性の変更とセルの追加で、既存のセル内の選択や位置を写せる。 */
export const createTableNormalizationExtension = (
  createId: () => string,
  onTableChangeRejected?: (reason: TableChangeRejection) => void,
): AnyExtension =>
  Extension.create({
    name: 'tepstTableNormalization',
    addProseMirrorPlugins: () => [
      new Plugin({
        key: new PluginKey('tepstTableNormalization'),
        filterTransaction: (transaction) => {
          if (!transaction.docChanged) return true
          const reason = checkTableChange(transaction.doc)
          if (reason === undefined) return true
          onTableChangeRejected?.(reason)
          return false
        },
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some((transaction) => transaction.docChanged)) {
            return null
          }
          const { tr } = newState
          newState.doc.descendants((node, pos) => {
            if (node.type.name === TABLE) {
              repairTable(tr, node, pos, createId)
            }
            return !node.isAtom
          })
          if (!tr.docChanged) {
            return null
          }
          keepCellSelection(tr, newState.selection)
          keepInputRuleUndoable(transactions, newState, tr)
          return tr
        },
      }),
    ],
  })
