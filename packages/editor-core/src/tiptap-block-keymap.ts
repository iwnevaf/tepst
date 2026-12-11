// 初版: Claude Code / claude-opus-5-5 / 2026-11-07 (#185)
//
// ブロックの構造を変えるキー（Enter・Backspace・Delete・Tab・Shift+Tab）と、分割したときの `id` の継ぎ方（05 §4.3・04 §4.2）。
//
// - `id` の継ぎ方（#112 の決裁 4）: 分割したときは、原則として前の側が `id` を継ぐ（`keepOnSplit: false` と、
//   ブロックの id のプラグインの重複の振り直し）。ただしブロックの先頭（オフセット 0）で分けたときは、元の中身の側（後ろ）が継ぎ、
//   上にできる空のブロックが新しい `id` になり、選択はその空のブロックに移る（#193 の決裁 3）。段落・見出し・表題・リストの項目で同じ規則にする。
//   範囲を選んで Enter を押したときも、選択を消した後の位置で同じ規則にする。
//   結合（Backspace）では前のブロックの `id` が残る。前のブロックが空なら（項目の先頭の必須の段落のほかは起きない）、
//   空のブロックを消して後ろの `id` が残る（段落どうしは ProseMirror の既定の `joinBackward` がこう動く）。
// - 空の文字ブロック（#193 の決裁 1・2・4）: 空の段落・見出し・表題・コードブロックで Enter を押しても何もしない（空のブロックは選択のある
//   1 つだけにする。消すのは tiptap-empty-blocks.ts）。リストの項目は、空なら 1 段上げる。atom（水平線・改ページ・編集できない
//   ブロック）を選択して Enter を押すと、後ろに空の段落を作って選択を移す。
// - リストの項目: Enter で分け、空の項目では 1 段上げる（最上位の項目ならリストから抜ける）。Tab で 1 段下げ、Shift+Tab で 1 段上げる。
// - 表のセルの中の Tab・Shift+Tab（04 §4.7.7）: セルの中のリストの項目を上げ下げできれば、それを先に当て、できなければ次・前のセルへ移る
//   （tiptap-table-structure.ts）。セルの外のリスト（表を含むリストの項目）は上げ下げしない。IME の変換中は扱わない。
//   項目の先頭の Backspace は前の項目と結合し、結合できないとき（先頭の項目・前の項目の末尾が段落でない）は 1 段上げる。
//   最後のセルの Tab で行を足すときは、表の command と同じく、前後に打った文字と別の Undo の 1 段にする（`runAsHistoryStep`。#451）。
// - 表のまわりの Backspace・Delete（04 §4.7.7。#451）: セルの先頭の Backspace・末尾の Delete は、リスト・引用などの規則（ここと Tiptap の
//   既定）を先に当て、どれも当たらなければ何もしない（隣のセルと結合させず、ブラウザの既定にも渡さない。`createTableBoundaryKeymapExtension`）。
//   表の直後のブロックの先頭の Backspace は表の最後のセルの最も後ろへ、表の直前のブロックの末尾の Delete は最初のセルの最も前へ
//   カーソルを移し、表の外の中身を表に結合しない。セルの範囲の選択の Backspace・Delete は tiptap-table-editing.ts が扱う。
// - 自前で扱うのは `SPLIT_TEXTBLOCKS`（段落・見出し・表題）の中と、コードブロックのキーだけである。ここで扱わないキーは
//   Tiptap の既定（`@tiptap/core` の Keymap）に任せる。引用の先頭の Backspace（引用から出す）は既定の動作である。
// - コードブロック: Enter・Shift+Enter は改行になる（Enter は既定の `newlineInCode`）。末尾で改行を 2 回続けて Enter を押すと
//   （空の行で Enter を 2 回）、その 2 つの改行を消してブロックの後ろに段落を作って抜ける（Tiptap の標準と同じ。Ctrl+Enter でも抜けられる）。
//   先頭（またはブロック全体が空）の Backspace は、`id` を保ったまま段落にし、`\n` は改行ノードになる。コードブロックは分割・結合の
//   `id` の規則の対象にしない（Enter で分けない）。コードブロックの直後のテキストブロックの先頭の Backspace と、コードブロックの末尾の
//   Delete は、そのテキストブロックの中身がマークの無いテキストと改行ノードだけなら既定の結合（コードブロックの末尾につなぎ、改行ノードは `\n`
//   になる）で、マークや atom を含むときはコードブロックに持ち込めないので何もしない（黙って捨てない）。
// - ブロックの型を替えても `id` を保つ（05 §4.3）。キーで型を替える箇所（コードブロックの先頭の Backspace、文書の先頭の空の見出しの
//   Backspace）は `setParagraphKeepingId` で、見出し・コードブロックでのリスト切り替え Action（`edit.toggleOrderedList`・
//   `edit.toggleBulletList`）は範囲版の `setParagraphsKeepingId` で段落にする。
// - ブロックの型を替える command（`toggleListKeepingId`・`toggleBlockquote`・`toggleTextblockKeepingId`・`setParagraphsKeepingId`・
//   `shiftEnterInCodeBlock`）は、ここのキー（Shift+Enter）と Action（editor-commands.ts）から呼ぶ。
//   書式・リスト・引用のショートカットキーはアプリ全体のリスナーから `AppApi` 経由で実行する（#195・#307）。
// - Backspace は、入力規則の直後なら先に規則を取り消す（`undoInputRule`。Tiptap の既定の Backspace と同じ順）。

import { Extension } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { canJoin } from '@tiptap/pm/transform'

import { selectedFigureNode } from './figure-editing'
import { macDeleteKeyAliases } from './platform-keys'
import { selectedRawTypst } from './raw-typst-editing'
import { CODE_BLOCK, readAttr } from './tiptap-schema'
import { TABLE, TABLE_CELL } from './tiptap-table'
import { cellEdgeSelection, tableEdgeCell } from './tiptap-table-editing'
import { appendRowFromLastCell, cellDepthAt, moveToAdjacentCell } from './tiptap-table-structure'

import type { AnyExtension, CommandProps, Editor } from '@tiptap/core'
import type { NodeType, Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import type { Selection } from '@tiptap/pm/state'

/** リストの項目のノードの名前。箇条書きと番号付きリスト（#187）で同じノードを使う */
export const LIST_ITEM = 'listItem'

/** 引用のノードの名前 */
export const BLOCKQUOTE = 'blockquote'

/** 箇条書きリストのノードの名前 */
export const BULLET_LIST = 'bulletList'

/** 番号付きリストのノードの名前 */
export const ORDERED_LIST = 'orderedList'

/** 見出しのノードの名前 */
export const HEADING = 'heading'

/** 表題のノードの名前 */
export const TITLE = 'title'

export { CODE_BLOCK }

/** 水平線のノードの名前 */
export const HORIZONTAL_RULE = 'horizontalRule'

/** 改ページのノードの名前 */
export const PAGE_BREAK = 'pageBreak'

/**
 * Enter・Backspace を自前で扱うテキストブロックの名前（分割・結合の `id` の規則を当てるもの）。
 * コードブロックは入れない（Enter は改行で、ほかのブロックと結合しない）
 */
const SPLIT_TEXTBLOCKS: ReadonlySet<string> = new Set(['paragraph', HEADING, TITLE])

const isSplitTextblock = (node: ProseMirrorNode | null | undefined): boolean =>
  node !== null && node !== undefined && SPLIT_TEXTBLOCKS.has(node.type.name)

/** 中身の無いブロックか。テキストブロックは中身が空、ほかのブロック（リストの項目など）は空のブロック 1 つだけを持つ */
const isEmptyBlock = (node: ProseMirrorNode): boolean => {
  if (node.isTextblock) {
    return node.content.size === 0
  }
  const { firstChild } = node
  return node.childCount === 1 && firstChild !== null && isEmptyBlock(firstChild)
}

/** `$pos` が、深さ `depth` のノードの中身の先頭にあるか（先頭の子をたどった先のテキストブロックのオフセット 0） */
const isAtStartOf = ($pos: ResolvedPos, depth: number): boolean => $pos.pos - $pos.start(depth) === $pos.depth - depth

interface SplitTarget {
  readonly depth: number
  readonly id: string
  readonly typeName: string
}

/** カーソルを含む深い方から `count` 段のノードのうち、カーソルが中身の先頭にあるもの（分けると前の側が空になるもの） */
const targetsAtStart = ($from: ResolvedPos, count: number): SplitTarget[] => {
  const targets: SplitTarget[] = []
  for (let depth = $from.depth; depth > Math.max($from.depth - count, 0); depth -= 1) {
    if (!isAtStartOf($from, depth)) {
      break
    }
    const node = $from.node(depth)
    const id = readAttr(node, 'id')
    if (typeof id === 'string') {
      targets.push({ depth, id, typeName: node.type.name })
    }
  }
  return targets
}

/**
 * `split`（カーソルの位置で深い方から `count` 段を分ける command）を実行し、オフセット 0 で分けたノードの `id` を後ろの側に移す。
 * 前の側（空のブロック）の `id` は消し、ブロックの id のプラグインに新しく振らせる
 */
const splitKeepingIds = ({ tr, dispatch }: CommandProps, count: number, split: () => boolean): boolean => {
  // 範囲を選んでいても、分ける command は選択を消してから `$from` で分けるので、`$from` で決める
  const { $from } = tr.selection
  const targets = targetsAtStart($from, count)
  if (!split()) {
    return false
  }
  // 分けた後のカーソルは、後ろの側の先頭にある
  const $at = tr.selection.$from
  const outer = Math.max($from.depth - count + 1, 1)
  if (dispatch === undefined || targets.length === 0 || $at.depth !== $from.depth) {
    return true
  }
  // 前の側は、いちばん外の分けたノードの直前にある。内側の前の側は、その末尾の子をたどった先にある
  let front = tr.doc.resolve($at.before(outer)).nodeBefore
  let frontPosition = front === null ? 0 : $at.before(outer) - front.nodeSize
  for (let depth = outer; depth <= $at.depth && front !== null; depth += 1) {
    if (depth > outer) {
      const parent: ProseMirrorNode = front
      front = parent.lastChild
      frontPosition += parent.nodeSize - 1 - (front?.nodeSize ?? 0)
    }
    const back = $at.node(depth)
    const target = targets.find((candidate) => candidate.depth === depth)
    const isSplitAtStart =
      target !== undefined &&
      back.type.name === target.typeName &&
      front?.type === back.type &&
      isAtStartOf($at, depth) &&
      isEmptyBlock(front) &&
      !isEmptyBlock(back)
    if (isSplitAtStart) {
      tr.setNodeAttribute(frontPosition, 'id', null)
      tr.setNodeAttribute($at.before(depth), 'id', target.id)
    }
    // 文字のあるブロックの先頭で分けたときは、選択を上にできた空の文字ブロックに移す（#193 の決裁 3）。
    // 見出しの先頭で分けると前の側は段落になる（型が違う）ので、`isSplitAtStart` とは別に確かめる
    const isTextblockSplitAtStart =
      depth === $at.depth && target !== undefined && front?.isTextblock === true && front.content.size === 0
    if (isTextblockSplitAtStart && back.content.size > 0) {
      tr.setSelection(TextSelection.create(tr.doc, frontPosition + 1))
    }
  }
  return true
}

/**
 * カーソルを含むテキストブロックが、リストの項目の直接の子の段落か。項目の 2 番目以降の見出しは含めない
 * （項目を分けず、普通のブロックと同じに分ける）
 */
const isInListItem = ($pos: ResolvedPos): boolean =>
  $pos.depth >= 2 && $pos.node(-1).type.name === LIST_ITEM && $pos.parent.type.name === 'paragraph'

/** コードブロックの末尾で、改行を 2 回続けた後に Enter を押したときの、2 つの改行を消す位置。当てはまらなければ `undefined` */
const codeBlockExitRange = (selection: CommandProps['tr']['selection']): { from: number; to: number } | undefined => {
  const { $from, empty: isEmpty } = selection
  if (!isEmpty || $from.parent.type.name !== CODE_BLOCK || $from.parentOffset !== $from.parent.content.size) {
    return undefined
  }
  const text = $from.parent.textContent
  return text.endsWith('\n\n') ? { from: $from.pos - 2, to: $from.pos } : undefined
}

const insertParagraphAfterSelectedBlock = ({ tr, dispatch }: CommandProps): boolean => {
  const { selection } = tr
  const paragraph = tr.doc.type.schema.nodes.paragraph
  const $after = tr.doc.resolve(selection.to)
  if (paragraph === undefined || !$after.parent.canReplaceWith($after.index(), $after.index(), paragraph)) {
    return false
  }
  if (dispatch !== undefined) {
    // `id` はブロックの id のプラグインが振る
    tr.insert(selection.to, paragraph.create())
    tr.setSelection(TextSelection.create(tr.doc, selection.to + 1))
  }
  return true
}

/**
 * atom（水平線・改ページ・編集できないブロック）を選択して Enter を押したら、後ろに空の段落を作って選択を移す（#193 の決裁 4）。
 * 同じ親の先頭でも Enter は後ろに作る（前へは左・上矢印。04 §4.2）。atom を選択していなければ `undefined`
 */
const enterOnSelectedBlock = (props: CommandProps): boolean | undefined => {
  const { selection } = props.tr
  if (!(selection instanceof NodeSelection) || !selection.node.isBlock) {
    return undefined
  }
  return insertParagraphAfterSelectedBlock(props)
}

/**
 * RawTypst ブロックか図を選択中に Mod-Enter を押したときは、直後に空の段落を作ってカーソルを移す（04 §4.4.1・§4.3.1）。
 * Enter は編集パネルを開く操作に割り当てているため、後続段落の挿入経路を用意する。表のセルの中でも同じで、行は足さない（04 §4.7.8）
 */
const exitSelectedEditableBlock = (props: CommandProps): boolean =>
  selectedRawTypst(props.tr.selection) === undefined && selectedFigureNode(props.tr.selection) === undefined
    ? false
    : insertParagraphAfterSelectedBlock(props)

const enter = (props: CommandProps): boolean => {
  const { $from, $to, empty: isEmpty } = props.tr.selection
  const isHandledOnSelectedBlock = enterOnSelectedBlock(props)
  if (isHandledOnSelectedBlock !== undefined) {
    return isHandledOnSelectedBlock
  }
  const exitRange = codeBlockExitRange(props.tr.selection)
  if (exitRange !== undefined) {
    return props.chain().deleteRange(exitRange).exitCode().run()
  }
  // 空の文字ブロック（段落・見出し・表題・コードブロック）では、Enter を押しても何もしない（空のブロックを続けて作らない。LyX と同じ。
  // #193 の決裁 2）。ただし空の項目（中身の無い段落 1 つだけ）では 1 段上げ、最上位の項目ならリストから抜ける
  if (isEmpty && $from.parent.isTextblock && $from.parent.content.size === 0) {
    const isEmptyListItem = isInListItem($from) && $from.node(-1).childCount === 1
    return isEmptyListItem ? props.commands.liftListItem(LIST_ITEM) : true
  }
  // 1 つの文字ブロックの中身をすべて選んで押したときは、中身を消すだけにする（消すと空のブロックになり、そこで押す Enter は
  // 何もしない。分けると空のブロックが 2 つできて、選択の無い前の側が `id` ごと消える）
  const isWholeTextblockSelected =
    !isEmpty &&
    $from.parent.isTextblock &&
    $from.sameParent($to) &&
    $from.parentOffset === 0 &&
    $to.parentOffset === $to.parent.content.size
  if (isWholeTextblockSelected) {
    return props.commands.deleteSelection()
  }
  if (!isSplitTextblock($from.parent)) {
    return false
  }
  if (isInListItem($from)) {
    // 段落と項目の 2 段を分ける
    return splitKeepingIds(props, 2, () => props.commands.splitListItem(LIST_ITEM))
  }
  // 選択を消した後に後ろの側に中身が残るときだけ（空のブロックは原則のとおり前の側が継ぐ）
  const hasContentAfter = isEmpty ? $from.parent.content.size > 0 : $to.parentOffset < $to.parent.content.size
  if ($from.parentOffset === 0 && hasContentAfter) {
    return splitKeepingIds(props, 1, () => props.commands.splitBlock())
  }
  // それ以外（中ほどで分ける・空の段落など）は既定の Enter に任せる。分けると前の側が `id` を継ぐ
  return false
}

/**
 * カーソルを含むテキストブロック（範囲を選んでいれば、その両端が同じテキストブロックの中にあるもの）を、`id` を保ったまま段落にする。
 * 型を替えても `id` を保つ（05 §4.3）。コードブロックの `\n` は改行ノードになる（改行ノードの `linebreakReplacement`）。
 * 段落なら何もしない
 */
const setParagraphKeepingId = ({ tr, dispatch }: CommandProps): boolean => {
  const { $from, $to } = tr.selection
  const paragraph = tr.doc.type.schema.nodes.paragraph
  if (paragraph === undefined || !$from.parent.isTextblock || !$from.sameParent($to)) {
    return false
  }
  if (dispatch !== undefined && $from.parent.type !== paragraph) {
    tr.setBlockType($from.pos, $from.pos, paragraph, { id: readAttr($from.parent, 'id') })
  }
  return true
}

/**
 * テキストブロックの中身を、コードブロックの末尾にそのまま入れられるか（マークの無いテキストと改行ノードだけか）。
 * 改行ノードは結合のときに `\n` になる。入れられない中身（マーク・数式などの atom）は既定の結合が黙って捨てる
 */
const fitsInCodeBlock = (textblock: ProseMirrorNode): boolean => {
  const { linebreakReplacement } = textblock.type.schema
  let isFit = true
  textblock.forEach((child) => {
    const isPlainText = child.isText && child.marks.length === 0
    if (!isPlainText && child.type !== linebreakReplacement) {
      isFit = false
    }
  })
  return isFit
}

/** `$pos` を含むブロックの、同じ親の中で `offset`（-1 なら前、1 なら後ろ）にある兄弟 */
const siblingOf = ($pos: ResolvedPos, offset: -1 | 1): ProseMirrorNode | null => {
  if ($pos.depth === 0) {
    return null
  }
  const index = $pos.index($pos.depth - 1) + offset
  const parent = $pos.node($pos.depth - 1)
  return index >= 0 && index < parent.childCount ? parent.child(index) : null
}

/**
 * コードブロックの先頭（または全体が空）の Backspace は、`id` を保ったまま段落にする。直後のテキストブロックの先頭の Backspace は、
 * コードブロックに入れられない中身なら何もしない（黙って捨てない）
 */
const backspaceAroundCodeBlock = (props: CommandProps): boolean | undefined => {
  const { $from, empty: isEmpty } = props.tr.selection
  if (!isEmpty || $from.parentOffset !== 0) {
    return undefined
  }
  if ($from.parent.type.name === CODE_BLOCK) {
    return setParagraphKeepingId(props) ? true : undefined
  }
  const previous = siblingOf($from, -1)
  if (previous?.type.name !== CODE_BLOCK || !$from.parent.isTextblock) {
    return undefined
  }
  // 入れられる中身なら、既定の結合に任せる（コードブロックの末尾につながる）
  return fitsInCodeBlock($from.parent) ? undefined : true
}

/**
 * コードブロックの末尾の Delete（Backspace の逆向き）。直後のテキストブロックの中身をコードブロックに入れられないなら、何もしない
 * （黙って捨てない）。それ以外は既定の Delete に任せる
 */
const deleteAtCodeBlockEnd = ({ tr }: CommandProps): boolean => {
  const { $from, empty: isEmpty } = tr.selection
  if (!isEmpty || $from.parent.type.name !== CODE_BLOCK || $from.parentOffset !== $from.parent.content.size) {
    return false
  }
  const next = siblingOf($from, 1)
  return next !== null && next.isTextblock && !fitsInCodeBlock(next)
}

/**
 * 文書の先頭の空の見出し・表題と、セルのただ 1 つのブロックの空の見出し・表題の Backspace は、`id` を保ったまま段落にする
 * （Tiptap の既定は `clearNodes` で、新しい `id` になる。既定がこれを行うのも、この 2 つの場合である）
 */
const backspaceAtDocumentStart = (props: CommandProps): boolean | undefined => {
  const { $from, empty: isEmpty } = props.tr.selection
  const isAtDocumentStart = $from.depth === 1 && $from.index(0) === 0
  const isOnlyBlockInCell =
    $from.depth >= 2 && $from.node(-1).type.name === TABLE_CELL && $from.node(-1).childCount === 1
  if (
    !isEmpty ||
    $from.parentOffset !== 0 ||
    !(isAtDocumentStart || isOnlyBlockInCell) ||
    ($from.parent.type.name !== HEADING && $from.parent.type.name !== TITLE) ||
    $from.parent.content.size > 0
  ) {
    return undefined
  }
  return setParagraphKeepingId(props) ? true : undefined
}

/**
 * カーソルがブロックの中身の `direction` の側の端（先頭・末尾）にあるとき、ProseMirror の結合の境目（`joinBackward`・`joinForward` の
 * `$cut` に当たる）の向こうのブロックと、その位置。文字ブロックから外へ、最初（最後）の子である間だけたどり、セル（`isolating`）か
 * 文書の直下で止まる。境目が無ければ `undefined`
 */
const blockAcrossCut = (
  selection: Selection,
  direction: -1 | 1,
): { readonly node: ProseMirrorNode; readonly pos: number } | undefined => {
  const { $from, empty: isEmpty } = selection
  const isAtEdge = direction === -1 ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size
  if (!isEmpty || !$from.parent.isTextblock || !isAtEdge) return undefined
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const parent = $from.node(depth - 1)
    const index = $from.index(depth - 1) + direction
    if (index >= 0 && index < parent.childCount) {
      const node = parent.child(index)
      return { node, pos: direction === -1 ? $from.before(depth) - node.nodeSize : $from.after(depth) }
    }
    if (parent.type.spec.isolating === true) return undefined
  }
  return undefined
}

/**
 * 表の直後のブロックの先頭の Backspace（`direction` が -1）は、表の最後のセルの最も後ろへ、表の直前のブロックの末尾の Delete（1）は、
 * 表の最初のセルの最も前へ選択を移す（04 §4.7.7）。最も後ろ（前）が編集できないブロックなら、そのブロックを選ぶ。表を消さず、表の外の
 * 中身を表に結合しない（ProseMirror の既定の `joinBackward` は、表の直後の引用などの中身を最後のセルに結合する）。当てはまらなければ `false`
 */
const moveIntoTableAcrossCut =
  (direction: -1 | 1) =>
  ({ tr, dispatch }: CommandProps): boolean => {
    const across = blockAcrossCut(tr.selection, direction)
    if (across?.node.type.name !== TABLE) return false
    const side = direction === -1 ? 'end' : 'start'
    const cellPos = tableEdgeCell(across.node, across.pos, side)
    const target = cellPos === undefined ? null : cellEdgeSelection(tr.doc, cellPos, side)
    if (target === null) return false
    if (dispatch !== undefined) tr.setSelection(target).scrollIntoView()
    return true
  }

/**
 * 選択がセルの中身の `direction` の側の端（先頭・末尾）にあるか。文字ブロックの先頭（末尾）のカーソルで、文字ブロックからセルまでの
 * どの段でも最初（最後）の子であるとき
 */
const isAtCellBoundary = (selection: Selection, direction: -1 | 1): boolean => {
  const { $from, empty: isEmpty } = selection
  const isAtEdge = direction === -1 ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size
  if (!isEmpty || !$from.parent.isTextblock || !isAtEdge) return false
  for (let depth = $from.depth - 1; depth > 0; depth -= 1) {
    const index = direction === -1 ? $from.index(depth) : $from.indexAfter(depth)
    if (index !== (direction === -1 ? 0 : $from.node(depth).childCount)) return false
    if ($from.node(depth).type.name === TABLE_CELL) return true
  }
  return false
}

/** コードブロックの中の Shift+Enter は、改行ノードを置けないので、Enter と同じ改行にする */
export const shiftEnterInCodeBlock = ({ tr, dispatch }: CommandProps): boolean => {
  if (tr.selection.$from.parent.type.name !== CODE_BLOCK) {
    return false
  }
  if (dispatch !== undefined) {
    tr.insertText('\n')
  }
  return true
}

/** 引用で包む、外す（Tiptap の `toggleWrap`）。Action（`edit.toggleBlockquote`）から使う */
export const toggleBlockquote = ({ commands }: CommandProps): boolean => commands.toggleWrap(BLOCKQUOTE)

/** 選択範囲にかかるテキストブロックと、その位置。範囲が空なら、カーソルを含むテキストブロック 1 つ */
const selectedTextblocks = (
  selection: CommandProps['tr']['selection'],
): { readonly node: ProseMirrorNode; readonly pos: number }[] => {
  const blocks: { readonly node: ProseMirrorNode; readonly pos: number }[] = []
  selection.$from.doc.nodesBetween(selection.from, selection.to, (node, pos) => {
    if (node.isTextblock) {
      blocks.push({ node, pos })
      return false
    }
    return true
  })
  return blocks
}

/** ノードが型 `type` で、属性が `attrs` の値をすべて持つか */
const hasTypeAndAttrs = (node: ProseMirrorNode, type: NodeType, attrs: Readonly<Record<string, unknown>>): boolean =>
  node.type === type && Object.entries(attrs).every(([name, value]) => readAttr(node, name) === value)

/**
 * テキストブロックを、`id` を保ったまま型 `type`（属性 `attrs`）に替える。替えるブロックが無いとき、1 つでも替えられないとき
 * （親が許さない・コードブロックに入れられない中身を持つ）は何もせず `false` を返す。一部だけを替えたり、中身を黙って捨てたりしない
 */
const setTextblocks = (
  { tr, dispatch }: CommandProps,
  blocks: readonly { readonly node: ProseMirrorNode; readonly pos: number }[],
  type: NodeType,
  attrs: Readonly<Record<string, unknown>>,
): boolean => {
  const changing = blocks.filter(({ node }) => !hasTypeAndAttrs(node, type, attrs))
  if (changing.length === 0) {
    return false
  }
  const isConvertible = changing.every(({ node, pos }) => {
    const $pos = tr.doc.resolve(pos)
    const canPlace = $pos.parent.canReplaceWith($pos.index(), $pos.index() + 1, type)
    return canPlace && (type.name !== CODE_BLOCK || fitsInCodeBlock(node))
  })
  if (!isConvertible) {
    return false
  }
  if (dispatch !== undefined) {
    // 替えるブロックだけを 1 つずつ替える。範囲全体に `setBlockType` を当てると、型を替えないブロックの属性（段落の `align`・
    // コードブロックの `language` など）まで `attrs` で置き換えてしまう。`setNodeMarkup` は改行ノードと `\n` の置き換え
    // （`linebreakReplacement`）をしないので、ブロックの中の 1 点に `setBlockType` を当てる。後ろから替えて、前の位置をずらさない
    for (const { node, pos } of [...changing].reverse()) {
      tr.setBlockType(pos + 1, pos + 1, type, { ...attrs, id: readAttr(node, 'id') })
    }
  }
  return true
}

/**
 * 選択範囲のテキストブロックを、`id` を保ったまま型 `typeName`（属性 `attrs`）にする。すべてが既にその型（と属性）なら段落に戻す
 * （Tiptap の `toggleHeading`・`toggleCodeBlock` と同じ切り替え）。見出しの段を替えるときは、段落に戻さずに段を替える
 */
export const toggleTextblockKeepingId =
  (typeName: typeof HEADING | typeof TITLE | typeof CODE_BLOCK, attrs: Readonly<Record<string, unknown>> = {}) =>
  (props: CommandProps): boolean => {
    const { nodes } = props.tr.doc.type.schema
    const type = nodes[typeName]
    const paragraph = nodes.paragraph
    if (type === undefined || paragraph === undefined) {
      return false
    }
    const blocks = selectedTextblocks(props.tr.selection)
    const isActive = blocks.length > 0 && blocks.every(({ node }) => hasTypeAndAttrs(node, type, attrs))
    return isActive ? setTextblocks(props, blocks, paragraph, {}) : setTextblocks(props, blocks, type, attrs)
  }

/** 選択範囲のテキストブロックを、`id` を保ったまま段落にする。すべてが既に段落なら何もせず `false` を返す */
export const setParagraphsKeepingId = (props: CommandProps): boolean => {
  const paragraph = props.tr.doc.type.schema.nodes.paragraph
  return paragraph !== undefined && setTextblocks(props, selectedTextblocks(props.tr.selection), paragraph, {})
}

/**
 * 箇条書き・番号付きリストにする、外す、種類を替える（Tiptap の `toggleList`）。範囲に見出し・表題・コードブロックがあれば、先に `id` を
 * 保ったまま段落にする（Tiptap の `toggleList` は `clearNodes` で新しい `id` にする）。範囲が複数のブロックにかかるときも同じ。
 * Action（`edit.toggleOrderedList`・`edit.toggleBulletList`）から使う
 */
export const toggleListKeepingId =
  (listName: typeof BULLET_LIST | typeof ORDERED_LIST) =>
  ({ chain, commands, can }: CommandProps): boolean =>
    // すべてが既に段落なら `setParagraphsKeepingId` は `false` なので、そのまま `toggleList` を呼ぶ
    can().command(setParagraphsKeepingId)
      ? chain().command(setParagraphsKeepingId).toggleList(listName, LIST_ITEM).run()
      : commands.toggleList(listName, LIST_ITEM)

const backspace = (props: CommandProps): boolean => {
  const { tr, dispatch, commands } = props
  const isHandledAroundCodeBlock = backspaceAroundCodeBlock(props) ?? backspaceAtDocumentStart(props)
  if (isHandledAroundCodeBlock !== undefined) {
    return isHandledAroundCodeBlock
  }
  const { $from, empty: isEmpty } = tr.selection
  // 項目の先頭の段落の、オフセット 0 だけを扱う。そうでなければ、表の直後のブロックの先頭かを見る
  // （項目の先頭では、リストの規則を先に当てる。1 段上げてリストを抜けた後の Backspace で表へ移る）
  if (!isEmpty || !isInListItem($from) || $from.parentOffset !== 0 || $from.index(-1) !== 0) {
    return moveIntoTableAcrossCut(-1)(props)
  }
  const itemDepth = $from.depth - 1
  const index = $from.index(itemDepth - 1)
  const previous = index > 0 ? $from.node(itemDepth - 1).child(index - 1) : null
  const itemStart = $from.before(itemDepth)
  // 前の項目が空になることは無い（空の項目は選択が出ると消える。tiptap-empty-blocks.ts）
  const previousLast = previous?.lastChild ?? null
  const canMerge =
    previousLast !== null &&
    isSplitTextblock(previousLast) &&
    canJoin(tr.doc, itemStart) &&
    previousLast.canReplace(previousLast.childCount, previousLast.childCount, $from.parent.content)
  if (canMerge) {
    // 前の項目の末尾の段落に、この項目の先頭の段落をつなぐ。項目の残りのブロックは前の項目に移る。
    // 前の項目と段落が `id` を保つ
    if (dispatch !== undefined) {
      tr.join(itemStart, 2)
    }
    return true
  }
  return commands.liftListItem(LIST_ITEM)
}

/**
 * リストの規則（`sinkListItem`・`liftListItem`）が対象にするリストが、深さ `cellDepth` のセルの内側にあるか。
 * どちらの command も、選択の両端を含むブロックの範囲のうち、先頭の子がリストの項目であるノード（リスト）を対象にする
 * （prosemirror-schema-list）。選択の一端だけがセルの中のリストにあると、表を含む外のリストが対象になるので、そのときは当てない
 */
const isListInCell = (selection: Selection, cellDepth: number): boolean => {
  const { $from, $to } = selection
  if ($from.depth < cellDepth || $to.depth < cellDepth || $from.before(cellDepth) !== $to.before(cellDepth))
    return false
  const range = $from.blockRange($to, (node) => node.firstChild?.type.name === LIST_ITEM)
  return range !== null && range.depth > cellDepth
}

/** 渡した変更を、前後の変更とまとめない Undo の 1 段にして実行する（structured-editor.ts の表の command と同じ扱い） */
export type RunAsHistoryStep = (run: () => boolean) => boolean

/**
 * Tab（`direction` が 1）・Shift+Tab（-1）。表のセルの中では、セルの中のリストの項目を上げ下げできればそれを当て、できなければセルを移る。
 * 最後のセルの Tab で行を足すときは、`runAsHistoryStep` で Undo の 1 段にする。セルの外では、リストの項目を上げ下げするだけ
 * （`false` ならブラウザの既定）
 */
const tabKey = (editor: Editor, direction: 1 | -1, runAsHistoryStep: RunAsHistoryStep): boolean => {
  const shiftListItem = (): boolean =>
    direction === 1 ? editor.commands.sinkListItem(LIST_ITEM) : editor.commands.liftListItem(LIST_ITEM)
  const { selection } = editor.state
  const isCellSelection = selection instanceof CellSelection
  const cellDepth = isCellSelection ? undefined : cellDepthAt(selection.$head)
  if (!isCellSelection && cellDepth === undefined) return shiftListItem()
  // ProseMirror は変換中のキーをキーマップに渡さないが、変換の印が残っている間も表の形を変えないよう、ここでも確かめる
  if (editor.view.composing) return false
  if (cellDepth !== undefined && isListInCell(selection, cellDepth) && shiftListItem()) return true
  if (editor.commands.command(moveToAdjacentCell(direction))) return true
  return direction === 1 && runAsHistoryStep(() => editor.commands.command(appendRowFromLastCell))
}

/**
 * ブロックの構造を変えるキー。`createTepstExtensions` の並びで後ろに置くので、Tiptap の既定のキー（`@tiptap/core` の Keymap）より先に呼ばれる
 * （Tiptap は後ろの拡張のキーマップを先に呼ぶ）
 */
export const createBlockKeymapExtension = (runAsHistoryStep: RunAsHistoryStep = (run) => run()): AnyExtension =>
  Extension.create({
    name: 'tepstBlockKeymap',
    addKeyboardShortcuts() {
      // `editor.commands` はその時点の状態に結び付くので、キーを押すたびに読む
      const { editor } = this
      const run = (command: (props: CommandProps) => boolean) => () => editor.commands.command(command)
      // 入力規則の直後なら、規則を取り消して打った文字に戻す（Tiptap の既定の Backspace と同じ順。リストの項目の先頭の扱いより先に見る）。
      // Mod・Shift の Backspace も、Tiptap の既定と同じく Backspace と同じに扱う（表の直後で結合させないため）
      const backspaceKey = (): boolean => editor.commands.undoInputRule() || run(backspace)()
      const deleteKey = (): boolean => run(moveIntoTableAcrossCut(1))() || run(deleteAtCodeBlockEnd)()
      // キーの名前が 10 §3.2 の命名に合わないので、組で書く
      const shortcuts: [string, () => boolean][] = [
        ['Enter', run(enter)],
        ['Backspace', backspaceKey],
        ['Mod-Backspace', backspaceKey],
        ['Shift-Backspace', backspaceKey],
        ['Delete', deleteKey],
        ['Mod-Delete', deleteKey],
        // macOS・iOS では、Tiptap の既定の Keymap が削除のキーに別名を足す。別名でも同じ規則を当てる（#522）。
        // Option+D（`Alt-d`）も、Tiptap の既定が削除（`joinForward`）として扱うので、規則を通すために残す
        ...macDeleteKeyAliases(backspaceKey, deleteKey),
        ['Shift-Enter', run(shiftEnterInCodeBlock)],
        ['Mod-Enter', run(exitSelectedEditableBlock)],
        ['Tab', () => tabKey(editor, 1, runAsHistoryStep)],
        ['Shift-Tab', () => tabKey(editor, -1, runAsHistoryStep)],
      ]
      return Object.fromEntries(shortcuts)
    },
  })

/**
 * セルの先頭の Backspace・末尾の Delete を、ほかのどの規則も当たらなかったときに止める（04 §4.7.7）。止めないと、ブラウザの既定の
 * 削除が隣のセルの DOM を結合する。リスト・引用などの規則（ブロックのキーと Tiptap の既定の Keymap）を先に当てるため、優先度を下げて、
 * それらのキーマップより後に呼ばれるようにする（Tiptap はプラグインを優先度の高い順に並べる）
 */
export const createTableBoundaryKeymapExtension = (): AnyExtension =>
  Extension.create({
    name: 'tepstTableBoundaryKeymap',
    priority: 1,
    addKeyboardShortcuts() {
      const { editor } = this
      const stopAt = (direction: -1 | 1) => (): boolean => isAtCellBoundary(editor.state.selection, direction)
      const shortcuts: [string, () => boolean][] = [
        ['Backspace', stopAt(-1)],
        ['Mod-Backspace', stopAt(-1)],
        ['Shift-Backspace', stopAt(-1)],
        ['Delete', stopAt(1)],
        ['Mod-Delete', stopAt(1)],
        // Option+D（`Alt-d`）は macOS の既定では文字の入力なので止めない（止めるとセルの末尾で文字を打てない。PR #526 のレビュー）
        ...macDeleteKeyAliases(stopAt(-1), stopAt(1), { shouldIncludeTextInputKeys: false }),
      ]
      return Object.fromEntries(shortcuts)
    },
  })
