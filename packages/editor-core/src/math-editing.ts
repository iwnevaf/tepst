// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#282)

import { NodeSelection } from '@tiptap/pm/state'

import { canPlaceDisplayMath, readMathAttrs } from './tiptap-math'

import type { MathMode, MathStyle, MathSyntax, TepstDocument } from '@tepst/platform'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Selection, Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

const mathTargetBrand: unique symbol = Symbol('mathTarget')

/** このエディタの式を指す値。呼び出し側は位置を持たず、この値をそのまま返す */
export type MathTarget = symbol & { readonly [mathTargetBrand]: true }

export interface MathValue {
  readonly src: string
  readonly syntax: MathSyntax
}

/** `StructuredEditor.updateMath` の結果。更新して履歴を作ったか、無変更だったか、対象失効・変換中で実行できなかったか */
export type MathUpdateResult = 'updated' | 'unchanged' | 'invalid'

export interface MathOpenRequest extends MathValue {
  readonly mode: MathMode
  readonly target: MathTarget
}

export type MathInsertCommandName = 'insertMathInline' | 'insertMathDisplay'

export interface MathInsertCommand {
  readonly type: MathInsertCommandName
  readonly syntax: MathSyntax
}

/**
 * 文書の設定から数式の見た目（`MathStyle`）を作る。本文の NodeView と、app-core の編集中の組版の両方がこれを使う
 * （項目を足すときに片方だけ直し忘れないため。04 §3.2・§4.4）
 */
export const toMathStyle = ({
  settings: {
    text: { font, size, lang, leading },
  },
}: TepstDocument): MathStyle => ({ font, size, lang, leading })

export const mathMode = (node: ProseMirrorNode | null): MathMode | undefined => {
  if (node?.type.name !== 'math') return undefined
  return readMathAttrs(node).display ? 'display' : 'inline'
}

export const selectedMath = (selection: Selection): NodeSelection | undefined =>
  selection instanceof NodeSelection && mathMode(selection.node) !== undefined ? selection : undefined

/** 選択範囲を式に差し替える。実行できるかの判定でも、同じ transaction を作って確かめる */
export const prepareMathInsertion = (
  state: EditorState,
  { type, syntax }: MathInsertCommand,
): { transaction: Transaction; position: number } | undefined => {
  const nodeType = state.schema.nodes.math
  if (nodeType === undefined) return undefined
  const isDisplay = type === 'insertMathDisplay'
  if (isDisplay && !canPlaceDisplayMath(state.selection.$from.parent)) return undefined
  const node = nodeType.create({ display: isDisplay, src: '', syntax })
  const transaction = state.tr.replaceSelectionWith(node, false)
  let position: number | undefined
  // 挿入位置は段落の分割や親の補完で変わる。変更区間の中で、この transaction が挿入したノードを探す
  transaction.mapping.maps[0]?.forEach((_oldStart, _oldEnd, start, end) => {
    transaction.doc.nodesBetween(start, end, (candidate, candidatePosition) => {
      if (candidate === node) position = candidatePosition
      return position === undefined
    })
  })
  if (position === undefined) return undefined
  if (isDisplay && !canPlaceDisplayMath(transaction.doc.resolve(position).parent)) return undefined
  transaction.setSelection(NodeSelection.create(transaction.doc, position))
  return { transaction, position }
}

interface MathTargets {
  readonly request: (doc: ProseMirrorNode, position: number) => MathOpenRequest | undefined
  readonly positionOf: (target: MathTarget) => number | undefined
  readonly map: (transaction: Transaction) => void
  readonly clear: () => void
}

export const createMathTargets = (): MathTargets => {
  const positions = new Map<MathTarget, number>()
  return {
    request: (doc: ProseMirrorNode, position: number): MathOpenRequest | undefined => {
      const node = doc.nodeAt(position)
      const mode = mathMode(node)
      if (node === null || mode === undefined) return undefined
      for (const [target, current] of positions) {
        if (current === position) return { ...readMathAttrs(node), mode, target }
      }
      const target = Symbol('math') as MathTarget
      positions.set(target, position)
      return { ...readMathAttrs(node), mode, target }
    },
    positionOf: (target: MathTarget): number | undefined => positions.get(target),
    map: ({ mapping, doc, docChanged: hasDocChanged }: Transaction): void => {
      if (!hasDocChanged) return
      for (const [target, position] of positions) {
        const mapped = mapping.mapResult(position, 1)
        if (mapped.deleted || mathMode(doc.nodeAt(mapped.pos)) === undefined) {
          positions.delete(target)
        } else if (mapped.pos !== position) {
          positions.set(target, mapped.pos)
        }
      }
    },
    clear: (): void => {
      positions.clear()
    },
  }
}

interface PointerPress {
  /**
   * 本文で押している主ボタンのクリックが指す、文字の間の位置。押していない・Shift を押している・続けてのクリック・
   * 式などの atom を押したときは `undefined`（atom のクリックは ProseMirror の `handleClickOn` が扱う）
   */
  readonly clickedTextPosition: () => number | undefined
  /**
   * 本文でボタンを押している（クリックの途中）か。Shift・続けてのクリック・atom のクリックなど、`clickedTextPosition` が
   * `undefined` のときも `true`
   */
  readonly isPressed: () => boolean
  readonly destroy: () => void
}

/**
 * 本文で押しているクリックを覚える。本文のクリックで数式の編集を確定すると、mousedown のフォーカスの中で文書が替わり、
 * ProseMirror が DOM の選択を式の選択に書き戻すので、ブラウザが置こうとしたキャレットが失われる（式が選ばれたまま、
 * 続けて打つと式が消える）。確定のときにクリックの位置を読み、そこへキャレットを置くために使う（04 §4.4。#639）
 */
export const trackPointerPress = (view: EditorView): PointerPress => {
  let pressed: { readonly left: number; readonly top: number; readonly isPlain: boolean } | undefined
  const onDown = (event: MouseEvent): void => {
    // Shift・続けてのクリックも押下として覚える（本文へのフォーカスがクリックによるものと分かるように）。
    // 位置へ置くのは、ただのクリックだけ（Shift の範囲の選択・語の選択は ProseMirror が扱う）
    pressed = {
      left: event.clientX,
      top: event.clientY,
      isPlain: event.button === 0 && !event.shiftKey && event.detail <= 1,
    }
  }
  const onUp = (): void => {
    pressed = undefined
  }
  const root = view.dom.ownerDocument
  const win = root.defaultView
  // ドラッグ（HTML5 のドラッグ）を始めると、Chromium は mouseup を出さない。キー入力・窓のフォーカスの喪失でも、
  // クリックの途中ではなくなったとみなす（古い押下で、クリックではない確定のキャレットを動かさないため。#639）
  const releases = ['mouseup', 'dragstart', 'dragend', 'keydown'] as const
  view.dom.addEventListener('mousedown', onDown)
  for (const type of releases) root.addEventListener(type, onUp, true)
  win?.addEventListener('blur', onUp)
  return {
    clickedTextPosition: () => {
      if (pressed?.isPlain !== true) return undefined
      const found = view.posAtCoords(pressed)
      if (found === null) return undefined
      if (found.inside >= 0 && view.state.doc.nodeAt(found.inside)?.isAtom === true) return undefined
      return found.pos
    },
    isPressed: () => pressed !== undefined,
    destroy: () => {
      view.dom.removeEventListener('mousedown', onDown)
      for (const type of releases) root.removeEventListener(type, onUp, true)
      win?.removeEventListener('blur', onUp)
    },
  }
}
