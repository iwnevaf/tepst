// 初版: Codex / GPT-6.2 Sol / 2026-11-22 (#350)

import { NodeSelection, Selection, TextSelection } from '@tiptap/pm/state'

import { readAttr } from './tiptap-schema'

import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'

type Direction = -1 | 1

export const isDisplayMath = (node: ProseMirrorNode | null): boolean =>
  node?.type.name === 'math' && readAttr(node, 'display') === true

/** 数式だけが占める行の、段落の端にあるキャレット位置から、数式の位置を返す。 */
const displayAtParagraphEdge = ($pos: ResolvedPos, dir: Direction): number | undefined => {
  if (dir > 0 && $pos.parentOffset === 0 && isDisplayMath($pos.nodeAfter)) return $pos.pos
  if (dir < 0 && $pos.parentOffset === $pos.parent.content.size && isDisplayMath($pos.nodeBefore)) {
    return $pos.pos - 1
  }
  return undefined
}

/** 試作 S8 と同様に別行数式を 1 行とみなし、数式が関係しない上下の移動はブラウザに任せる。 */
export const createMathVerticalNavigation = (): ((view: EditorView, dir: Direction) => boolean) => {
  let goalX: number | undefined
  let lastSelection: Selection | undefined
  let lastDocument: ProseMirrorNode | undefined

  return (view, dir) => {
    const { state } = view
    const { doc, selection } = state
    if (lastDocument !== doc || lastSelection?.eq(selection) !== true) goalX = undefined
    const select = (next: Selection): boolean => {
      view.dispatch(state.tr.setSelection(next).scrollIntoView())
      lastSelection = view.state.selection
      lastDocument = view.state.doc
      return true
    }
    const selectMath = (pos: number): boolean => select(NodeSelection.create(doc, pos))

    let rect: { readonly left: number; readonly top: number; readonly bottom: number }
    let mathPos: number | undefined
    if (selection instanceof NodeSelection && isDisplayMath(selection.node)) {
      mathPos = selection.from
      const dom = view.nodeDOM(mathPos)
      const element = view.dom.ownerDocument.defaultView?.Element
      if (element === undefined || !(dom instanceof element)) return false
      rect = dom.getBoundingClientRect()
    } else if (selection instanceof TextSelection && selection.empty) {
      const isBeforeMath = isDisplayMath(selection.$head.nodeAfter)
      const isAfterMath = isDisplayMath(selection.$head.nodeBefore)
      // 数式の手前では前の行の末尾、数式の直後では次の行の先頭から横位置を取る。
      rect = view.coordsAtPos(selection.head, isBeforeMath && !(dir < 0 && isAfterMath) ? -1 : 1)
      goalX ??= rect.left
      if (dir > 0 && isBeforeMath) return selectMath(selection.head)
      if (dir < 0 && isAfterMath) return selectMath(selection.head - 1)
    } else {
      return false
    }
    goalX ??= rect.left
    const from = mathPos ?? selection.head
    const isAhead = (pos: number): boolean => dir * (pos - from) > 0
    const edge = dir > 0 ? selection.$to : selection.$from
    const neighbor = dir > 0 ? edge.nodeAfter : edge.nodeBefore
    if (mathPos !== undefined && isDisplayMath(neighbor)) {
      return selectMath(dir > 0 ? edge.pos : edge.pos - 1)
    }
    const hasInlineNeighbor = mathPos !== undefined && neighbor !== null

    // 高い画像や複数行の式でも、その行の上端・下端を起点に、段落間の余白を越えて探す。
    const lineEdge = dir > 0 ? rect.bottom : rect.top
    for (const distance of [4, 10, 18, 28, 40]) {
      const hit = view.posAtCoords({ left: goalX, top: lineEdge + dir * distance })
      if (hit === null) continue
      const $hit = doc.resolve(hit.pos)
      if (hasInlineNeighbor) {
        // 高い数式の先の行が画面外にある場合、座標からは別の段落が返ることがある。
        if ($hit.sameParent(edge) && isAhead(hit.pos)) return select(TextSelection.create(doc, hit.pos))
        continue
      }
      for (const pos of [hit.inside, hit.pos, hit.pos - 1]) {
        if (pos >= 0 && isAhead(pos) && isDisplayMath(doc.nodeAt(pos))) return selectMath(pos)
      }
      if (!$hit.parent.inlineContent || !isAhead(hit.pos)) continue
      if (mathPos !== undefined && displayAtParagraphEdge($hit, dir > 0 ? -1 : 1) === mathPos) continue
      const beside = displayAtParagraphEdge($hit, dir)
      if (beside !== undefined && beside !== mathPos) return selectMath(beside)
      if (mathPos !== undefined) return select(TextSelection.create(doc, hit.pos))
      return false
    }

    if (mathPos === undefined) return false
    // 次の段落が表示領域の外にあるときも、文章の端まで上下で移動できるようにする。
    if (displayAtParagraphEdge(edge, dir > 0 ? -1 : 1) === mathPos) {
      const next = Selection.findFrom(doc.resolve(dir > 0 ? edge.after() : edge.before()), dir, true)
      if (next !== null) {
        const beside = displayAtParagraphEdge(next.$head, dir)
        return beside === undefined ? select(next) : selectMath(beside)
      }
    }
    return select(TextSelection.create(doc, edge.pos))
  }
}
