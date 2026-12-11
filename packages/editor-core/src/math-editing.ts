// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#282)

import { NodeSelection } from '@tiptap/pm/state'

import { canPlaceDisplayMath, readMathAttrs } from './tiptap-math'

import type { MathMode, MathStyle, MathSyntax, TepstDocument } from '@tepst/platform'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Selection, Transaction } from '@tiptap/pm/state'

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
