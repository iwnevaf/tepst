// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#491)
//
// 図の command（挿入・属性の更新・キャプションの追加）と、図を指す不透明な値（04 §4.3.1）。
// 呼び出し側（app-core）は位置を持たず、`FigureTarget` を返すだけにする（`RawTypstTarget` と同じ形。raw-typst-editing.ts）。

import { NodeSelection, TextSelection } from '@tiptap/pm/state'

import {
  FIGURE,
  FIGURE_CAPTION,
  PREVENT_CLEAR_DOCUMENT,
  isFigureCaption,
  isFigureNode,
  markFreshFigureCaption,
  readFigureAttrs,
} from './tiptap-figure'

import type { FigureAttrs } from './tiptap-figure'
import type { FigureAlign } from '@tepst/platform'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Selection, Transaction } from '@tiptap/pm/state'

const figureTargetBrand: unique symbol = Symbol('figureTarget')

/** このエディタの図を指す不透明な値。呼び出し側は位置を持たず、そのまま返す */
export type FigureTarget = symbol & { readonly [figureTargetBrand]: true }

/** 図の今の値（編集パネルに出す。#494） */
export interface FigureValue extends FigureAttrs {
  /** キャプションのノードがあるか */
  readonly hasCaption: boolean
}

/** 挿入する図の値。`width` を省くと本文の幅の 50%、`align` を省くと中央（#487 の 4） */
export interface FigureInsertion {
  readonly asset: string
  readonly width?: string | null
  readonly align?: FigureAlign | null
}

/** 図の属性の変更。省いたものは変えない。`null` は値を消す（`width` は元の大きさ、`align` は既定値の中央） */
export interface FigureUpdate {
  readonly width?: string | null
  readonly align?: FigureAlign | null
}

/** 挿入した図の既定の幅（#487 の 4。iwnevaf 決定 / 2026-12-01 / 会話） */
const DEFAULT_FIGURE_WIDTH = '50%'

/** 中央は既定値なので書かない（05 §2） */
const toAlignAttr = (align: FigureAlign | null | undefined): FigureAlign | null =>
  align === undefined || align === null || align === 'center' ? null : align

/** 選択範囲が図そのものを 1 つ選んでいれば、その `NodeSelection` を返す（キャプションの中の選択は含めない） */
export const selectedFigureNode = (selection: Selection): NodeSelection | undefined =>
  selection instanceof NodeSelection && isFigureNode(selection.node) ? selection : undefined

/** 選択範囲が図を 1 つ選んでいるか、キャプションの中にあれば、その図の位置を返す */
export const figurePositionOf = (selection: Selection): number | undefined => {
  if (selection instanceof NodeSelection) {
    return isFigureNode(selection.node) ? selection.from : undefined
  }
  const { $from, $to } = selection
  return $from.depth >= 2 && $from.parent.type.name === FIGURE_CAPTION && $from.sameParent($to)
    ? $from.before(-1)
    : undefined
}

/** 図を入れる範囲（`from`〜`to`。同じなら位置）。ドロップ・貼り付けの位置（`FigurePlace`）が持つ */
export interface FigureRange {
  readonly from: number
  readonly to: number
}

/**
 * `range` に図を入れる transaction を作る。キャプションの中なら、その図の後ろに置く。ブロックの境目（文字ブロックの外）の位置には、
 * そのまま入れる。それ以外は範囲を図で置き換える（段落の途中なら段落を分ける。`replaceSelectionWith` と同じ）
 */
const insertAtRange = (
  state: EditorState,
  node: ProseMirrorNode,
  { from, to }: FigureRange,
): Transaction | undefined => {
  const { doc } = state
  if (from < 0 || to > doc.content.size || from > to) return undefined
  const $from = doc.resolve(from)
  if (isFigureCaption($from.parent) && $from.sameParent(doc.resolve(to))) {
    const figure = $from.before(-1)
    const figureNode = doc.nodeAt(figure)
    return figureNode === null ? undefined : state.tr.insert(figure + figureNode.nodeSize, node)
  }
  if (from === to && !$from.parent.inlineContent) {
    const index = $from.index()
    return $from.parent.canReplaceWith(index, index, node.type) ? state.tr.insert(from, node) : undefined
  }
  return state.tr.replaceRangeWith(from, to, node)
}

/**
 * 選択位置（`range` を渡したらその範囲）に図を挿入して選ぶ transaction を作る。選択は図で置き換える（選んだ図・範囲も置き換わる。
 * ほかのブロックの挿入と同じ）。キャプションの中の選択では、その図の後ろに置く（キャプションの文字は消さない）。置けなければ `undefined`
 */
export const prepareFigureInsertion = (
  state: EditorState,
  { asset, width = DEFAULT_FIGURE_WIDTH, align }: FigureInsertion,
  range?: FigureRange,
): { readonly transaction: Transaction; readonly position: number } | undefined => {
  const nodeType = state.schema.nodes[FIGURE]
  if (nodeType === undefined) return undefined
  const node = nodeType.create({ asset, width, align: toAlignAttr(align) })
  let transaction: Transaction | undefined
  if (range === undefined) {
    // キャプションの中では、キャプションを分けず（図を 2 つにしない）、その図の後ろに置く
    const caption = figurePositionOf(state.selection)
    const figure =
      caption === undefined || state.selection instanceof NodeSelection ? undefined : state.doc.nodeAt(caption)
    transaction =
      caption === undefined || figure === null || figure === undefined
        ? state.tr.replaceSelectionWith(node, false)
        : state.tr.insert(caption + figure.nodeSize, node)
  } else {
    transaction = insertAtRange(state, node, range)
  }
  if (transaction === undefined) return undefined
  let position: number | undefined
  // 挿入位置は段落の分割や親の補完で変わる。この transaction が挿入したノードを探す
  transaction.doc.descendants((candidate, candidatePosition) => {
    if (candidate === node) position = candidatePosition
    return position === undefined
  })
  if (position === undefined) return undefined
  transaction.setSelection(NodeSelection.create(transaction.doc, position))
  return { transaction, position }
}

/** 図の属性を変える transaction を作る。変わらなければ `undefined` */
export const prepareFigureUpdate = (
  state: EditorState,
  position: number,
  update: FigureUpdate,
): Transaction | undefined => {
  const node = state.doc.nodeAt(position)
  if (node === null || !isFigureNode(node)) return undefined
  const previous = readFigureAttrs(node)
  const width = update.width === undefined ? previous.width : update.width
  const align = update.align === undefined ? previous.align : toAlignAttr(update.align)
  if (width === previous.width && align === previous.align) return undefined
  return state.tr
    .setNodeAttribute(position, 'width', width)
    .setNodeAttribute(position, 'align', align)
    .setMeta(PREVENT_CLEAR_DOCUMENT, true)
}

/**
 * 図にキャプションを足して、カーソルを中に置く transaction を作る。キャプションがあれば中（末尾）へ移るだけにする。
 * 足したキャプションは、一度も入力しないうちは選択が中にある間だけ残る（tiptap-empty-blocks.ts）
 */
export const prepareFigureCaption = (state: EditorState, position: number): Transaction | undefined => {
  const node = state.doc.nodeAt(position)
  const captionType = state.schema.nodes[FIGURE_CAPTION]
  if (node === null || !isFigureNode(node) || captionType === undefined) return undefined
  const captionStart = position + 1
  const existing = node.firstChild
  if (existing !== null) {
    return state.tr.setSelection(TextSelection.create(state.doc, captionStart + existing.nodeSize - 1)).scrollIntoView()
  }
  const tr = state.tr.insert(captionStart, captionType.create()).setMeta(PREVENT_CLEAR_DOCUMENT, true)
  markFreshFigureCaption(tr, captionStart)
  return tr.setSelection(TextSelection.create(tr.doc, captionStart + 1)).scrollIntoView()
}

/** 図の今の値 */
export const readFigureValue = (node: ProseMirrorNode): FigureValue => ({
  ...readFigureAttrs(node),
  hasCaption: node.childCount > 0,
})

interface FigureTargets {
  readonly request: (doc: ProseMirrorNode, position: number) => FigureTarget | undefined
  readonly positionOf: (target: FigureTarget) => number | undefined
  readonly map: (transaction: Transaction) => void
  readonly clear: () => void
}

/** transaction をまたいで図の位置を追う表を作る（raw-typst-editing.ts の `createRawTypstTargets` と同じ扱い） */
export const createFigureTargets = (): FigureTargets => {
  const positions = new Map<FigureTarget, number>()
  return {
    request: (doc, position) => {
      if (!isFigureNode(doc.nodeAt(position))) return undefined
      for (const [target, current] of positions) {
        if (current === position) return target
      }
      const target = Symbol('figure') as FigureTarget
      positions.set(target, position)
      return target
    },
    positionOf: (target) => positions.get(target),
    map: ({ mapping, doc, docChanged: hasDocChanged }) => {
      if (!hasDocChanged) return
      for (const [target, position] of positions) {
        const mapped = mapping.mapResult(position, 1)
        if (mapped.deleted || !isFigureNode(doc.nodeAt(mapped.pos))) {
          positions.delete(target)
        } else if (mapped.pos !== position) {
          positions.set(target, mapped.pos)
        }
      }
    },
    clear: () => {
      positions.clear()
    },
  }
}

const figurePlaceBrand: unique symbol = Symbol('figurePlace')

/**
 * 画像のドロップ・貼り付けで図を入れる場所を指す不透明な値（#493）。取り込みを待つ間の編集をまたいで位置を追う。
 * 呼び出し側は位置を持たず、`insertFigure` に渡して、使い終えたら `releaseFigurePlace` で返す
 */
export type FigurePlace = symbol & { readonly [figurePlaceBrand]: true }

/** ドロップ・貼り付けされた画像のファイルと、入れる場所（#493）。取り込みは呼び出し側（app-core）が行う */
export interface ImageFilesRequest {
  /** 画像のファイル（メディアタイプが `image/` のもの）。ドロップ・貼り付けの順 */
  readonly files: readonly File[]
  readonly place: FigurePlace
}

interface FigurePlaces {
  readonly create: (range: FigureRange) => FigurePlace
  readonly rangeOf: (place: FigurePlace) => FigureRange | undefined
  /** 次の図を入れる位置にする（入れた図の直後） */
  readonly moveTo: (place: FigurePlace, position: number) => void
  readonly release: (place: FigurePlace) => void
  readonly map: (transaction: Transaction) => void
  readonly clear: () => void
}

/**
 * transaction をまたいで、図を入れる場所を追う表を作る（`createFigureTargets` と同じ扱い）。範囲は内側へ縮むように写す
 * （範囲の端に打った文字を、図で置き換えない）。範囲が消えたら、その位置にする。文書を作り直したら（Undo・開く）、全部を捨てる
 */
export const createFigurePlaces = (): FigurePlaces => {
  const ranges = new Map<FigurePlace, FigureRange>()
  return {
    create: (range) => {
      const place = Symbol('figurePlace') as FigurePlace
      ranges.set(place, range)
      return place
    },
    rangeOf: (place) => ranges.get(place),
    moveTo: (place, position) => {
      if (ranges.has(place)) ranges.set(place, { from: position, to: position })
    },
    release: (place) => {
      ranges.delete(place)
    },
    map: ({ mapping, docChanged: hasDocChanged }) => {
      if (!hasDocChanged) return
      for (const [place, { from, to }] of ranges) {
        if (from === to) {
          // 位置で打った文字の後ろへ動かない（続けて入れる図が、入れた図の直後に並ぶように）
          const position = mapping.map(from, -1)
          ranges.set(place, { from: position, to: position })
          continue
        }
        const mappedFrom = mapping.map(from, 1)
        const mappedTo = Math.max(mappedFrom, mapping.map(to, -1))
        ranges.set(place, { from: mappedFrom, to: mappedTo })
      }
    },
    clear: () => {
      ranges.clear()
    },
  }
}
