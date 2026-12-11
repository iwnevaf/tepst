// 初版: Antigravity / Gemini 4 Neon / 2026-11-27 (#431)

import { NodeSelection } from '@tiptap/pm/state'

import { RAW_TYPST, readRawTypstAttrs } from './tiptap-raw-typst'
import { readAttr } from './tiptap-schema'

import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Selection, Transaction } from '@tiptap/pm/state'

const rawTypstTargetBrand: unique symbol = Symbol('rawTypstTarget')

/** このエディタの RawTypst ブロックを指す不透明な値。呼び出し側は位置を持たず、そのまま返す */
export type RawTypstTarget = symbol & { readonly [rawTypstTargetBrand]: true }

/** 編集欄を開く合図の内容 */
export interface RawTypstOpenRequest {
  readonly target: RawTypstTarget
  readonly src: string
}

/** `node` が RawTypst ブロックか */
export const isRawTypstNode = (node: ProseMirrorNode | null | undefined): boolean => node?.type.name === RAW_TYPST

/** 選択範囲が RawTypst ブロック 1 つを指していればその `NodeSelection` を返す */
export const selectedRawTypst = (selection: Selection): NodeSelection | undefined =>
  selection instanceof NodeSelection && isRawTypstNode(selection.node) ? selection : undefined

/** 現在のエディタの文書から、指定の ID を持つ RawTypst を探す */
export const findRawTypstPosition = (doc: ProseMirrorNode, blockId: string): number | undefined => {
  let found: number | undefined
  doc.descendants((node, position) => {
    if (found !== undefined) return false
    if (isRawTypstNode(node) && readAttr(node, 'id') === blockId) {
      found = position
    }
    return found === undefined
  })
  return found
}

/**
 * 選択位置に空の RawTypst ブロックを挿入して選択する transaction を作る。
 */
export const prepareRawTypstInsertion = (
  state: EditorState,
): { readonly transaction: Transaction; readonly position: number } | undefined => {
  const nodeType = state.schema.nodes[RAW_TYPST]
  if (nodeType === undefined) return undefined
  const node = nodeType.create({ src: '' })
  const transaction = state.tr.replaceSelectionWith(node, false)
  let position: number | undefined
  transaction.mapping.maps[0]?.forEach((_oldStart, _oldEnd, start, end) => {
    transaction.doc.nodesBetween(start, end, (candidate, candidatePosition) => {
      if (candidate === node) position = candidatePosition
      return position === undefined
    })
  })
  if (position === undefined) return undefined
  transaction.setSelection(NodeSelection.create(transaction.doc, position))
  return { transaction, position }
}

interface RawTypstTargets {
  readonly request: (doc: ProseMirrorNode, position: number) => RawTypstOpenRequest | undefined
  readonly positionOf: (target: RawTypstTarget) => number | undefined
  readonly map: (transaction: Transaction) => void
  readonly clear: () => void
}

/**
 * Transaction をまたいで編集中の RawTypst ブロックの位置を追跡する表を作る。
 */
export const createRawTypstTargets = (): RawTypstTargets => {
  const positions = new Map<RawTypstTarget, number>()
  return {
    request: (doc: ProseMirrorNode, position: number): RawTypstOpenRequest | undefined => {
      const node = doc.nodeAt(position)
      if (node === null || !isRawTypstNode(node)) return undefined
      for (const [target, current] of positions) {
        if (current === position) return { ...readRawTypstAttrs(node), target }
      }
      const target = Symbol('rawTypst') as RawTypstTarget
      positions.set(target, position)
      return { ...readRawTypstAttrs(node), target }
    },
    positionOf: (target: RawTypstTarget): number | undefined => positions.get(target),
    map: ({ mapping, doc, docChanged: hasDocChanged }: Transaction): void => {
      if (!hasDocChanged) return
      for (const [target, position] of positions) {
        const mapped = mapping.mapResult(position, 1)
        if (mapped.deleted || !isRawTypstNode(doc.nodeAt(mapped.pos))) {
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
