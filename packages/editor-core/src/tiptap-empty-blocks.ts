// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#194)
//
// 編集中の空の文字ブロック（#193 の決定 1・5。04 §4.2）。
//
// - 空の文字ブロック（中身の無い段落・見出し・表題・コードブロック。改行（Shift+Enter）だけの段落・見出し・表題も含める）は、選択（ProseMirror の選択。DOM のフォーカスではない）の
//   あるものだけを残す。選択が外へ出たら消す。ツールバーの操作やウィンドウの切り替えでは ProseMirror の選択は動かないので消えない。
// - 消すと空になる入れ子のブロック（引用・リスト・項目）は、まとめて消す（AST の正規形の規則と同じ。tiptap-adapter.ts の `normalize`）。
// - リストの項目の先頭の段落は、項目にほかの中身があれば空でも消さない（スキーマが `paragraph block*` のため）。
// - 文書のただ 1 つのブロックは消さない（ProseMirror の文書は空にできない）。AST では落ちて `body: []` になる。
// - セルの最後の文字ブロックは残す。引用やリストを消すとセルが空になるときは空の段落に替える（04 §4.7.3）。
// - AST（DocStore の文書）は空のブロックを持たないので、消しても文書は変わらず、Undo の履歴にも残らない（#193 の決定 7）。
// - 図のキャプション（#491。#487 の 5）は、キャプションだけを消し、図（画像）は残す（親へ進まない）。中身があったキャプションが空になったら、
//   選択が中にあってもすぐに消し、図を選ぶ。足したばかりで一度も入力していないキャプション（`figureCaptionFreshKey`）は、選択が中にある間だけ
//   残す。IME の変換中は消さず、変換が終わってから判定する（変換の終わりに `checkEmptyBlocks` の印の transaction を流す。structured-editor.ts）。

import { Extension } from '@tiptap/core'
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'

import { figureCaptionFreshKey, isFigureCaption } from './tiptap-figure'
import { TABLE_CELL } from './tiptap-table'

import type { AnyExtension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Selection, Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/**
 * 中身の無い文字ブロックか。改行ノード（Shift+Enter）だけを持つものも空と見なす（空の段落で縦の空きを作らせない。
 * AST の側の判定（tiptap-adapter.ts の `hasNoContent`）と同じ）
 */
export const isEmptyTextblock = (node: ProseMirrorNode): boolean => {
  if (!node.isTextblock) {
    return false
  }
  const { linebreakReplacement } = node.type.schema
  let isEmpty = true
  node.forEach((child) => {
    if (child.type !== linebreakReplacement) {
      isEmpty = false
    }
  })
  return isEmpty
}

interface Range {
  readonly from: number
  readonly to: number
  readonly replaceWithParagraph?: boolean
  /** 図のキャプションを消すとき、その図の位置 */
  readonly figure?: number
}

/**
 * 位置 `pos` にある空の文字ブロックを消すときに、消す範囲。中身が空になる親（引用・リスト・項目）を含める。
 * 消せないとき（項目の先頭の必須の段落・文書のただ 1 つのブロック）は `undefined`
 */
const removalRange = (doc: ProseMirrorNode, pos: number, node: ProseMirrorNode): Range | undefined => {
  const $pos = doc.resolve(pos)
  // 図のキャプションは、キャプションだけを消す。図（画像）は中身が無くても残す
  if (isFigureCaption(node)) {
    return { from: pos, to: pos + node.nodeSize, figure: $pos.before() }
  }
  let from = pos
  let to = pos + node.nodeSize
  for (let depth = $pos.depth; ; depth -= 1) {
    const parent = $pos.node(depth)
    const index = $pos.index(depth)
    if (parent.childCount > 1) {
      // 項目の先頭の段落は、項目にほかの中身があれば残す
      const isRequiredHead = parent.type.name === 'listItem' && index === 0
      return isRequiredHead ? undefined : { from, to }
    }
    if (depth === 0) {
      // 文書のただ 1 つのブロックは消さない
      return undefined
    }
    if (parent.type.name === TABLE_CELL) {
      return from === pos ? undefined : { from, to, replaceWithParagraph: true }
    }
    // 親の中身がこれだけなら、親ごと消す
    from = $pos.before(depth)
    to = $pos.after(depth)
  }
}

/** 空の文字ブロックの中に、選択の端（anchor か head）があるか */
const containsSelection = (pos: number, node: ProseMirrorNode, selection: Selection): boolean =>
  [selection.anchor, selection.head].some((position) => position > pos && position < pos + node.nodeSize)

/** 消せる空の文字ブロックを 1 つ探す。`candidates` を渡せば、その位置のブロックだけを調べる */
const findRemovable = (
  doc: ProseMirrorNode,
  isKept: (pos: number, node: ProseMirrorNode) => boolean,
  candidates?: readonly number[],
): Range | undefined => {
  const check = (node: ProseMirrorNode, pos: number): Range | undefined =>
    isEmptyTextblock(node) && !isKept(pos, node) ? removalRange(doc, pos, node) : undefined
  if (candidates !== undefined) {
    for (const pos of candidates) {
      const node = doc.nodeAt(pos)
      const range = node === null ? undefined : check(node, pos)
      if (range !== undefined) {
        return range
      }
    }
    return undefined
  }
  let found: Range | undefined
  doc.descendants((node, pos) => {
    if (found !== undefined) {
      return false
    }
    if (node.isTextblock) {
      found = check(node, pos)
      return false
    }
    // atom の中にはブロックが無いので、たどらない
    return !node.isAtom
  })
  return found
}

/** 編集中のエディタで空のブロックを残す条件。`undefined` なら、空のブロックをすべて消す（AST から作り直した文書の形） */
interface KeepRule {
  /** IME の変換中か。変換中は、選択のある空のキャプションを消さない */
  readonly isComposing: boolean
  /** 足したばかりのキャプションの位置 */
  readonly freshCaption: number | undefined
}

/**
 * `tr` の文書から、消せる空の文字ブロックをすべて消す。`keep` があれば、その規則で選択のあるものを残す。
 * 消すと別の空のブロックが消せるようになる（項目の 2 つ目の空の段落を消すと、先頭の空の段落だけの項目になる）ので、無くなるまで繰り返す
 */
const removeEmptyTextblocks = (tr: Transaction, keep: KeepRule | undefined, candidates?: readonly number[]): void => {
  const isKept = (pos: number, node: ProseMirrorNode): boolean => {
    if (keep === undefined || !containsSelection(pos, node, tr.selection)) return false
    // 中身があったキャプションは、選択が中にあっても消す。変換中と、足したばかりのものは残す
    return !isFigureCaption(node) || keep.isComposing || pos === keep.freshCaption
  }
  let range = findRemovable(tr.doc, isKept, candidates)
  while (range !== undefined) {
    const paragraph = range.replaceWithParagraph === true ? tr.doc.type.schema.nodes.paragraph : undefined
    const removed = tr.doc.nodeAt(range.from)
    const hasHadSelection =
      range.figure !== undefined && removed !== null && containsSelection(range.from, removed, tr.selection)
    if (paragraph === undefined) {
      tr.delete(range.from, range.to)
    } else {
      tr.replaceWith(range.from, range.to, paragraph.create())
    }
    // 選択のあったキャプションを消したら、図を選ぶ（#487 の 5）
    if (keep !== undefined && hasHadSelection && range.figure !== undefined) {
      tr.setSelection(NodeSelection.create(tr.doc, tr.mapping.map(range.figure)))
    }
    range = findRemovable(tr.doc, isKept)
  }
}

/**
 * 選択の位置を、空の文字ブロックをすべて消した文書（AST から作り直したときのエディタの文書）の位置に写す。
 * DocStore の履歴に積む選択は、Undo/Redo で AST から作り直した文書に戻すので、この位置で持つ
 */
export const selectionWithoutEmptyBlocks = (
  state: EditorState,
): { anchor: number; head: number; kind?: 'text' | 'cell' } => {
  const { tr } = state
  removeEmptyTextblocks(tr, undefined)
  if (state.selection instanceof CellSelection) {
    return {
      anchor: tr.mapping.map(state.selection.$anchorCell.pos),
      head: tr.mapping.map(state.selection.$headCell.pos),
      kind: 'cell',
    }
  }
  const { anchor, head } = state.selection
  return { anchor: tr.mapping.map(anchor), head: tr.mapping.map(head) }
}

/** 選択の端を含む空の文字ブロックの位置（選択だけが動いたときに調べる候補） */
const selectedEmptyTextblocks = (selection: Selection): number[] =>
  [selection.$anchor, selection.$head].flatMap(($pos) =>
    $pos.depth > 0 && isEmptyTextblock($pos.parent) ? [$pos.before()] : [],
  )

/** 空のブロックを調べ直す合図の印。IME の変換が終わったとき（文書が変わらないこともある）に流す */
const CHECK_EMPTY_BLOCKS = 'tepstCheckEmptyBlocks'

/**
 * 空のブロックを調べ直す transaction を流す。変換の後に残った空のキャプションを消すために、変換が終わったときに呼ぶ。
 * 空のキャプションが無ければ何もしない（余計な transaction を流さない）
 */
export const checkEmptyBlocks = (view: EditorView): void => {
  const emptyCaptions: number[] = []
  view.state.doc.descendants((node, position) => {
    if (emptyCaptions.length > 0) return false
    if (isFigureCaption(node) && isEmptyTextblock(node)) emptyCaptions.push(position)
    return !node.isTextblock
  })
  if (emptyCaptions.length > 0) view.dispatch(view.state.tr.setMeta(CHECK_EMPTY_BLOCKS, true))
}

/**
 * 選択が外へ出た空の文字ブロックを消すプラグイン。`isComposing` は、ProseMirror の変換中の印（`view.composing`）のほかに、
 * 変換の始まりを早く知る判定（structured-editor.ts の scheduler）を渡す
 */
export const createEmptyBlockExtension = (isComposing: () => boolean = () => false): AnyExtension =>
  Extension.create({
    name: 'tepstEmptyBlock',
    addProseMirrorPlugins: () => {
      let viewRef: EditorView | undefined
      return [
        new Plugin({
          key: new PluginKey('tepstEmptyBlock'),
          view: (view) => {
            viewRef = view
            return {
              destroy: () => {
                viewRef = undefined
              },
            }
          },
          appendTransaction: (transactions, oldState, newState) => {
            const isDocChanged = transactions.some((transaction) => transaction.docChanged)
            const isCheckRequested = transactions.some(
              (transaction) => transaction.getMeta(CHECK_EMPTY_BLOCKS) === true,
            )
            if (!isDocChanged && !isCheckRequested && !transactions.some((transaction) => transaction.selectionSet)) {
              return null
            }
            const { tr } = newState
            const keep: KeepRule = {
              isComposing: (viewRef?.composing ?? false) || isComposing(),
              freshCaption: figureCaptionFreshKey.getState(newState),
            }
            // 選択だけが動いたときは、前の選択があった空のブロックだけを調べる（空のブロックは選択のある 1 つだけなので）。
            // 文書が変わったとき・調べ直す合図のときは全体を調べる（ブロックの id のプラグインと同じく、ブロックの数に比例する）
            const candidates =
              isDocChanged || isCheckRequested ? undefined : selectedEmptyTextblocks(oldState.selection)
            removeEmptyTextblocks(tr, keep, candidates)
            return tr.docChanged ? tr : null
          },
        }),
      ]
    },
  })
