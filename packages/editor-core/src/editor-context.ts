// 初版: Codex / 不明 / 2026-11-27 (#305)

import { AllSelection, NodeSelection, Selection, TextSelection } from '@tiptap/pm/state'
import { CellSelection, cellAround, isInTable } from '@tiptap/pm/tables'

import { figurePositionOf, selectedFigureNode } from './figure-editing'
import { mathMode, selectedMath } from './math-editing'
import { isRawTypstNode, selectedRawTypst } from './raw-typst-editing'
import { isFigureNode } from './tiptap-figure'

import type { EditorView } from '@tiptap/pm/view'

export interface EditorContextPoint {
  readonly left: number
  readonly top: number
}

export interface EditorContext {
  readonly point: EditorContextPoint
  readonly hasTextSelection: boolean
  readonly isMathSelected: boolean
  readonly isRawTypstSelected: boolean
  /** 図そのものを選んでいるか、キャプションの中に選択がある（#494） */
  readonly isFigureSelected: boolean
  readonly isInTable: boolean
}

const isPointInTextSelection = (view: EditorView, selection: TextSelection, point: EditorContextPoint): boolean => {
  const range = view.dom.ownerDocument.createRange()
  const start = view.domAtPos(selection.from, 1)
  const end = view.domAtPos(selection.to, -1)
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset)
  return Array.from(range.getClientRects()).some(
    (rect) => point.left >= rect.left && point.left < rect.right && point.top >= rect.top && point.top < rect.bottom,
  )
}

const selectAtPoint = (view: EditorView, point: EditorContextPoint): boolean => {
  const hit = view.posAtCoords(point)
  if (hit === null) return false

  const { doc, selection } = view.state
  const position = doc.resolve(hit.pos)
  const hitNode = hit.inside >= 0 ? doc.nodeAt(hit.inside) : null
  const isMathHit = mathMode(hitNode) !== undefined
  const isRawTypstHit = isRawTypstNode(hitNode)
  // キャプションの中のクリックはキャプションのノードに当たるので、図に当たるのは画像の部分のクリックである
  const isFigureHit = isFigureNode(hitNode)
  if (selection instanceof CellSelection) {
    // セルの選択は文書上の連続した範囲ではないので、矩形に含まれるセルを調べる。
    const cell = cellAround(position) ?? (hit.inside < 0 ? null : cellAround(doc.resolve(hit.inside + 1)))
    const selectedCells = new Set<number>()
    selection.forEachCell((_node, cellPosition) => {
      selectedCells.add(cellPosition)
    })
    if (cell !== null && selectedCells.has(cell.pos)) return true
  } else if (selection instanceof NodeSelection) {
    if (hit.inside === selection.from) return true
  } else if (selection instanceof AllSelection) {
    return true
  } else if (selection instanceof TextSelection && !selection.empty) {
    if (isMathHit || isRawTypstHit || isFigureHit) {
      if (hit.inside >= selection.from && hit.inside < selection.to) return true
    } else if (hit.pos >= selection.from && hit.pos <= selection.to) {
      const isAtEdge = hit.pos === selection.from || hit.pos === selection.to
      // 選択の端の文字と隣の文字は、同じキャレット位置に丸められることがある。
      if (!isAtEdge || isPointInTextSelection(view, selection, point)) return true
    }
  }

  const next =
    isMathHit || isRawTypstHit || isFigureHit ? NodeSelection.create(doc, hit.inside) : Selection.near(position)
  if (!selection.eq(next)) view.dispatch(view.state.tr.setSelection(next))
  return true
}

const selectionPoint = (view: EditorView): EditorContextPoint => {
  const { selection } = view.state
  const selectedNode = selectedMath(selection) ?? selectedRawTypst(selection) ?? selectedFigureNode(selection)
  const dom = selectedNode === undefined ? null : view.nodeDOM(selectedNode.from)
  const rect = dom instanceof Element ? dom.getBoundingClientRect() : view.coordsAtPos(selection.head)
  return { left: rect.left, top: rect.bottom }
}

/** クリック先に選択を合わせる。キーで開いたときは選択を維持し、その位置にメニューを置く。 */
export const getEditorContext = (view: EditorView, point?: EditorContextPoint): EditorContext | undefined => {
  if (point !== undefined && !selectAtPoint(view, point)) return undefined

  const { state } = view
  const { selection } = state
  return {
    point: point ?? selectionPoint(view),
    hasTextSelection: (selection instanceof TextSelection || selection instanceof AllSelection) && !selection.empty,
    isMathSelected: selectedMath(selection) !== undefined,
    isRawTypstSelected: selectedRawTypst(selection) !== undefined,
    isFigureSelected: figurePositionOf(selection) !== undefined,
    isInTable: isInTable(state),
  }
}
