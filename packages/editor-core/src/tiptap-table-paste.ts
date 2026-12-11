// 初版: Claude Code / Opus 5.5 / 2026-11-28 (#453)
//
// 表の中への表の貼り付け（04 §4.7.9）。表でない中身をセルの範囲の選択に貼る規則は tiptap-table-editing.ts にある。
//
// - prosemirror-tables の `handlePaste`・`insertCells` は使わない（エージェント決定 / 2026-11-28 / PR #458。04 §4.7.9 の実装の細目）。
//   `handlePaste` はセルの範囲の選択に貼るとき、貼る表を範囲の大きさまで繰り返す・切り詰める（§4.7.9 は貼る表の大きさのまま）。
//   `insertCells` は、範囲にかかる結合したセルを範囲の境目で 2 つに分け（§4.7.5 の分割は 1×1 にする）、分けた側に同じ `id` の
//   セルを作り、置き換えたセルの `id` を貼るセルの `id` にする。どちらも公開されていない（`__insertCells`）ので、マス目から書く。
// - 置き換え方: 貼る先の表と貼る表をマス目にし、範囲（貼る先の左上から、貼る表の大きさ）のマスを貼る表のセルにした表を作り直して、
//   表のノードごと置き換える。範囲の外のセルは、ノードをそのまま使う（`id` と中身を保つ）。
//   - 範囲に一部だけかかる結合したセルは、§4.7.5 の分割の規則で 1×1 にする。左上のマスが範囲の外なら、そのセルが `id` と中身を保ち、
//     範囲の外のほかのマスには中身の無いセルを作る。
//   - 貼るセルの `id`: 貼るセルの左上のマスが、貼る前のセルの左上のマスなら、そのセルの `id` を保つ（中身を置き換えたセルとして扱う）。
//     見出し行の外へはみ出す縦の結合を縮めて空いたマスに置くセルも、同じく保つ。
//     ほかは `id` を付けず、ブロックの id のプラグインが振る。貼るセルの中のブロックは、貼る中身の `id` のままで、重複すれば
//     同じプラグインが後ろの側を振り直す（§4.7.5）。
//   - 行・列が足りなければ、表の下・右に足す。足したマスのうち範囲の外のマスは、中身の無いセルにする。
//   - 表の `headerRows`・`headerColumns` は変えない。貼るセルの縦の結合が見出し行の外へはみ出すなら、§4.7.4 の正規化と同じく
//     見出し行の最後の行までに縮め、空いたマスには中身の無いセルを置く（正規化に任せると、同じ行の後ろのセルが左へずれる）。

import { Fragment } from '@tiptap/pm/model'
import { CellSelection, TableMap } from '@tiptap/pm/tables'

import { TABLE, TABLE_CELL, TABLE_ROW, readTableNumber } from './tiptap-table'
import { findTableContext } from './tiptap-table-commands'

import type { Node as ProseMirrorNode, Slice } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'

/**
 * 両端が開いた 1 つだけの子を外した、貼る中身の並び。セルの中でコピーした文字も、ProseMirror は表・行・セルの文脈で包む
 * （両端が開いた slice）ので、外してから見る（prosemirror-tables の `pastedCells` と同じ見方）
 */
export const unwrapOpenSlice = (slice: Slice): Fragment => {
  let { content, openStart, openEnd } = slice
  while (content.childCount === 1 && openStart > 0 && openEnd > 0 && content.firstChild !== null) {
    content = content.firstChild.content
    openStart -= 1
    openEnd -= 1
  }
  return content
}

const childrenOf = (fragment: Fragment): ProseMirrorNode[] => {
  const nodes: ProseMirrorNode[] = []
  fragment.forEach((node) => nodes.push(node))
  return nodes
}

/**
 * 貼る中身が表なら、行ごとのセルの並び。表 1 つだけ・行の並び・セルの並び（1 行）のどれかのときだけで、表でない中身が混ざるなら `undefined`
 */
const pastedRows = (slice: Slice): ProseMirrorNode[][] | undefined => {
  let nodes = childrenOf(unwrapOpenSlice(slice))
  const [only] = nodes
  if (nodes.length === 1 && only?.type.name === TABLE) nodes = childrenOf(only.content)
  if (nodes.length === 0) return undefined
  if (nodes.every((node) => node.type.name === TABLE_ROW)) return nodes.map((row) => childrenOf(row.content))
  if (nodes.every((node) => node.type.name === TABLE_CELL)) return [nodes]
  return undefined
}

/** マス目に置いたセル。`node` が `undefined` なら、中身の無いセルを作る */
interface PlacedCell {
  readonly node: ProseMirrorNode | undefined
  readonly top: number
  readonly left: number
  readonly rowspan: number
  readonly colspan: number
  /** セルの `id`。`undefined` なら `id` を付けない（ブロックの id のプラグインが振る） */
  readonly id: unknown
}

/**
 * 貼るセルを、05 §2 の置き方（行ごとに、左から空いた位置）でマス目に置く。表の下へはみ出す縦の結合は最後の行までに縮め、
 * 上から縦に結合したセルと重なる横の結合は、重ならない幅まで縮める（§4.7.4 の正規化の 4・5 と同じ）。幅の足りない行には、
 * 中身の無いセルを足す（同じく 6）
 */
const placePastedCells = (
  rows: readonly ProseMirrorNode[][],
): { cells: PlacedCell[]; width: number; height: number } => {
  const height = rows.length
  const taken: boolean[][] = rows.map(() => [])
  const cells: PlacedCell[] = []
  const take = (top: number, left: number, rowspan: number, colspan: number): void => {
    for (let y = top; y < top + rowspan; y += 1) {
      for (let x = left; x < left + colspan; x += 1) {
        const row = taken[y]
        if (row !== undefined) row[x] = true
      }
    }
  }
  for (const [top, row] of rows.entries()) {
    let left = 0
    for (const node of row) {
      while (taken[top]?.[left] === true) left += 1
      const rowspan = Math.min(Math.max(1, readTableNumber(node, 'rowspan', 1)), height - top)
      let colspan = Math.max(1, readTableNumber(node, 'colspan', 1))
      for (let x = left + 1; x < left + colspan; x += 1) {
        if (taken.slice(top, top + rowspan).some((covered) => covered[x] === true)) {
          colspan = x - left
          break
        }
      }
      take(top, left, rowspan, colspan)
      cells.push({ node, top, left, rowspan, colspan, id: undefined })
      left += colspan
    }
  }
  const width = Math.max(0, ...taken.map((row) => row.length))
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (taken[y]?.[x] !== true) {
        take(y, x, 1, 1)
        cells.push({ node: undefined, top: y, left: x, rowspan: 1, colspan: 1, id: undefined })
      }
    }
  }
  return { cells, width, height }
}

interface Area {
  readonly top: number
  readonly left: number
  readonly bottom: number
  readonly right: number
}

const isInside = (area: Area, y: number, x: number): boolean =>
  y >= area.top && y < area.bottom && x >= area.left && x < area.right

/**
 * 貼る先の表のセルのうち、範囲の外に残るもの。範囲にかからないセルはそのまま、一部だけかかるセルは §4.7.5 の分割の規則で
 * 1×1 にした範囲の外のマスを返す。あわせて、左上のマスが範囲の中にあるセルの `id` を、そのマスで引けるようにする
 */
const keptCells = (
  table: ProseMirrorNode,
  map: TableMap,
  area: Area,
): { cells: PlacedCell[]; idAt: Map<string, unknown> } => {
  const cells: PlacedCell[] = []
  const idAt = new Map<string, unknown>()
  for (const offset of new Set(map.map)) {
    const node = table.nodeAt(offset)
    if (node === null) continue
    const rect = map.findCell(offset)
    const isOverlapping =
      rect.top < area.bottom && rect.bottom > area.top && rect.left < area.right && rect.right > area.left
    if (!isOverlapping) {
      cells.push({
        node,
        top: rect.top,
        left: rect.left,
        rowspan: rect.bottom - rect.top,
        colspan: rect.right - rect.left,
        id: node.attrs.id,
      })
      continue
    }
    if (isInside(area, rect.top, rect.left)) idAt.set(`${String(rect.top)}:${String(rect.left)}`, node.attrs.id)
    for (let y = rect.top; y < rect.bottom; y += 1) {
      for (let x = rect.left; x < rect.right; x += 1) {
        if (isInside(area, y, x)) continue
        const isOrigin = y === rect.top && x === rect.left
        cells.push({
          node: isOrigin ? node : undefined,
          top: y,
          left: x,
          rowspan: 1,
          colspan: 1,
          id: isOrigin ? node.attrs.id : undefined,
        })
      }
    }
  }
  return { cells, idAt }
}

const createCell = (state: EditorState, cell: PlacedCell): ProseMirrorNode | undefined => {
  const { tableCell, paragraph } = state.schema.nodes
  if (tableCell === undefined || paragraph === undefined) return undefined
  const attrs = { id: cell.id ?? null, colspan: cell.colspan, rowspan: cell.rowspan }
  const content = cell.node === undefined || cell.node.content.size === 0 ? paragraph.create() : cell.node.content
  return tableCell.createAndFill(attrs, content) ?? tableCell.create(attrs, paragraph.create())
}

const planTablePaste = (state: EditorState, slice: Slice) => {
  const context = findTableContext(state)
  const rows = pastedRows(slice)
  if (context === undefined || rows === undefined) return undefined
  const pasted = placePastedCells(rows)
  if (pasted.width === 0 || pasted.height === 0) return undefined
  const { rect } = context
  const area: Area = {
    top: rect.top,
    left: rect.left,
    bottom: rect.top + pasted.height,
    right: rect.left + pasted.width,
  }
  return { ...context, pasted, area }
}

/** 表の貼り付けで中身が置き換わるセルの位置。セル自身の ID はその位置に残る。 */
export const replacedTableCells = (state: EditorState, slice: Slice): ReadonlySet<number> | undefined => {
  const plan = planTablePaste(state, slice)
  if (plan === undefined) return undefined
  const { tablePos, map, area } = plan
  const replaced = new Set<number>()
  for (const offset of new Set(map.map)) {
    const { top, left } = map.findCell(offset)
    if (isInside(area, top, left)) replaced.add(tablePos + 1 + offset)
  }
  return replaced
}

/**
 * 表（セルの矩形）を表の中に貼る transaction（§4.7.9）。選択が表の中（カーソルのあるセル、またはセルの範囲の選択）にあり、
 * 貼る中身が表のときだけ作る。そうでなければ `undefined`
 */
export const pasteTableIntoTable = (state: EditorState, slice: Slice): Transaction | undefined => {
  const plan = planTablePaste(state, slice)
  if (plan === undefined) return undefined
  const { table, tablePos, map, pasted, area } = plan
  const height = Math.max(map.height, area.bottom)
  const width = Math.max(map.width, area.right)

  const { cells, idAt } = keptCells(table, map, area)
  const headerRows = readTableNumber(table, 'headerRows', 0)
  for (const cell of pasted.cells) {
    const top = area.top + cell.top
    const left = area.left + cell.left
    // 見出し行の外へはみ出す縦の結合は、見出し行の最後の行までに縮め、空いたマスを中身の無いセルにする。§4.7.4 の正規化に任せると、
    // 空いたマスを行の末尾に足したセルで埋めるので、同じ行の後ろのセルが左へずれるため
    const rowspan = top < headerRows ? Math.min(cell.rowspan, headerRows - top) : cell.rowspan
    cells.push({ ...cell, top, left, rowspan, id: idAt.get(`${String(top)}:${String(left)}`) })
    for (let y = top + rowspan; y < top + cell.rowspan; y += 1) {
      for (let x = left; x < left + cell.colspan; x += 1) {
        // 空いたマスに置くセルも、そのマスにあったセルの `id` を保つ（中身を置き換えたセルと同じ扱い）
        cells.push({
          node: undefined,
          top: y,
          left: x,
          rowspan: 1,
          colspan: 1,
          id: idAt.get(`${String(y)}:${String(x)}`),
        })
      }
    }
  }
  // 足した行・列のうち、範囲の外のマス
  for (let y = 0; y < height; y += 1) {
    for (let x = y < map.height ? map.width : 0; x < width; x += 1) {
      if (!isInside(area, y, x)) cells.push({ node: undefined, top: y, left: x, rowspan: 1, colspan: 1, id: undefined })
    }
  }

  const { tableRow } = state.schema.nodes
  if (tableRow === undefined) return undefined
  const byRow: PlacedCell[][] = Array.from({ length: height }, () => [])
  for (const cell of cells) byRow[cell.top]?.push(cell)
  const newRows: ProseMirrorNode[] = []
  for (const [y, placed] of byRow.entries()) {
    const rowCells = placed
      .sort((a, b) => a.left - b.left)
      .map((cell) => createCell(state, cell))
      .filter((cell) => cell !== undefined)
    const oldRow = y < table.childCount ? table.child(y) : undefined
    newRows.push(
      oldRow === undefined ? tableRow.create(null, rowCells) : oldRow.type.create(oldRow.attrs, rowCells, oldRow.marks),
    )
  }
  const newTable = table.type.create(table.attrs, Fragment.fromArray(newRows), table.marks)

  const tr = state.tr.replaceWith(tablePos, tablePos + table.nodeSize, newTable)
  const newMap = TableMap.get(newTable)
  const anchor = newMap.map[area.top * newMap.width + area.left]
  const head = newMap.map[(area.bottom - 1) * newMap.width + area.right - 1]
  if (anchor !== undefined && head !== undefined) {
    tr.setSelection(CellSelection.create(tr.doc, tablePos + 1 + anchor, tablePos + 1 + head))
  }
  return tr
}
