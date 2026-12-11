// 初版: Claude Code / Opus 5.5 / 2026-11-28 (#451)
//
// 表の中のキー操作とセルの範囲の選択（04 §4.7.7・§4.7.9）。Tab・Shift+Tab は tiptap-block-keymap.ts と tiptap-table-structure.ts にある。
//
// - prosemirror-tables の `tableEditing` は使わず、要る動作だけをこのプラグインに書く（エージェント決定 / 2026-11-28 / #451）。
//   `tableEditing` は、§4.7.4 と別の正規化（`fixTables`）を毎回の transaction の後に当て、表でない中身をセルの範囲の選択に貼ると
//   全部のセルを置き換え（§4.7.9 と違う）、矢印で表の外へ出られないときに空の段落を作らない（§4.7.7 と違う）。どれもプラグインの
//   中で決まっていて外せないので、セルの範囲の選択（`CellSelection`）・マス目（`TableMap`）・隣のセル（`nextCell`）などの部品だけを使う。
//   マウスのドラッグでの範囲の選択は、`tableEditing` の `mousedown` の扱いと同じ手順で書く（公開されていないため）。
// - キーはどれも、IME の変換中（`view.composing`。ProseMirror はこのときキーを渡さない）と IME の打鍵（`isComposing`・`Process`・
//   `Unidentified`。`keyCode` 229 に当たる）では扱わない。セルの範囲の選択で IME の打鍵が来たときだけ、変換が始まる前に選択を左上のセルのカーソルにする。
// - 矢印: セルの端（文字ブロックの端で、セルまでのどの段でも最初・最後の子）で、左右は文書の順の隣のセルへ、上下は同じ列の隣のセルへ
//   移る。右・下で移った先はセルの先頭、左・上ではセルの末尾にする。表の端では表の前・後ろへ出て、そこに文字を打てる位置が無ければ
//   （表が文書・引用・項目の先頭・末尾にある）空の段落を作る。セルの範囲の選択では、終点のセルの末尾（右・下）・先頭（左・上）の
//   カーソルにする（エージェント決定 / 2026-11-28 / #451）。
// - Shift+矢印: セルの端でセルの境界を越えると、セルの範囲の選択にする（選択の起点が同じセルにあるときだけ）。セルの範囲の選択では
//   終点を同じ列・行の隣のセルへ動かし、表の端では何もしない（表の外へ広げない。エージェント決定 / 2026-11-28 / #451）。
// - セルの範囲の選択で文字のキー・IME の打鍵・Enter が来たら、先に選択を範囲の左上（文書の順で最初）のセルの中身の末尾のカーソルにし、
//   キーはそのまま既定の動作に渡す。`beforeinput` の文字の入力・DOM の変更から来た文字の入力（`handleTextInput`）・表でない中身の
//   貼り付けも、同じカーソルに入れる。左上のセルに文字を打てる位置が無ければ、セルの末尾に空の段落を作ってそこに置く。
// - セルの範囲の選択の Backspace・Delete は、選んだセルの中身を空の段落 1 つにする（セルは残す）。macOS・iOS では、Tiptap の既定の
//   Keymap が足す削除のキーの別名（platform-keys.ts）も同じに扱う（#525）。扱わないと、別名が Tiptap の既定の `deleteSelection` に届き、
//   セルの中身を空にして選択を文字の選択にしてしまう。
// - 別のセルにまたがる文字の選択（ブラウザの既定の選択でできるもの）は、両端のセルの範囲の選択に直す（PR #454 のレビュー）。
//   `tableEditing` の `normalizeSelection` は、同じ選択を起点のブロックの中に縮めるが、§4.7.7 の「セルの境界を越えると範囲の選択」に
//   合わせて範囲の選択にする。

import { Extension } from '@tiptap/core'
import { keydownHandler } from '@tiptap/pm/keymap'
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state'
import { CellSelection, cellAround, inSameTable, nextCell } from '@tiptap/pm/tables'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import { MAC_BACKSPACE_KEYS, MAC_DELETE_KEYS, isApplePlatform } from './platform-keys'
import { findSelectionFrom } from './tiptap-figure'
import { TABLE, TABLE_CELL, TABLE_ROW, keepCellSelection } from './tiptap-table'
import { pasteTableIntoTable, unwrapOpenSlice } from './tiptap-table-paste'
import { tableCellPositions } from './tiptap-table-structure'

import type { RunAsHistoryStep } from './tiptap-block-keymap'
import type { AnyExtension } from '@tiptap/core'
import type { Node as ProseMirrorNode, ResolvedPos, Slice } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** セルの範囲の選択に入るセルに付けるクラス（見た目は packages/app の本文の CSS） */
const SELECTED_CELL_CLASS = 'tepst-table-cell--selected'

type Direction = -1 | 1
type Axis = 'horiz' | 'vert'

const ARROWS: ReadonlyMap<string, { readonly axis: Axis; readonly direction: Direction }> = new Map([
  ['ArrowLeft', { axis: 'horiz', direction: -1 }],
  ['ArrowRight', { axis: 'horiz', direction: 1 }],
  ['ArrowUp', { axis: 'vert', direction: -1 }],
  ['ArrowDown', { axis: 'vert', direction: 1 }],
])

/**
 * セルの中で選択できる、最も前（`start`）・最も後ろ（`end`）の選択。文字ブロックの端のカーソルか、端の編集できないブロックの
 * ノードの選択になる（末尾の文字ブロックの最後が数式なら、その直後のカーソル）。セルの中に無ければ `null`
 */
export const cellEdgeSelection = (doc: ProseMirrorNode, cellPos: number, side: 'start' | 'end'): Selection | null => {
  const cell = doc.nodeAt(cellPos)
  if (cell === null) return null
  const cellEnd = cellPos + cell.nodeSize
  const found =
    side === 'start' ? findSelectionFrom(doc.resolve(cellPos + 1), 1) : findSelectionFrom(doc.resolve(cellEnd - 1), -1)
  return found !== null && found.from > cellPos && found.to < cellEnd ? found : null
}

/** 表の、文書の順で最初（`start`）・最後（`end`）のセルの位置。全部の行がセルを持たないことは無い（§4.7.4 の正規化） */
export const tableEdgeCell = (table: ProseMirrorNode, tablePos: number, side: 'start' | 'end'): number | undefined => {
  const cells = tableCellPositions(table, tablePos)
  return side === 'start' ? cells[0] : cells.at(-1)
}

/**
 * セルの範囲の選択を、左上（文書の順で最初）のセルの中身の末尾のカーソルにする。文字を打てる位置が無いセルでは、セルの末尾に
 * 空の段落を作ってそこに置く（`id` はブロックの id のプラグインが振る）。セルの範囲の選択でなければ何もしない
 */
const collapseCellSelection = (tr: Transaction): Transaction => {
  const { selection } = tr
  if (!(selection instanceof CellSelection)) return tr
  let first = Number.POSITIVE_INFINITY
  selection.forEachCell((_cell, pos) => {
    first = Math.min(first, pos)
  })
  const cell = tr.doc.nodeAt(first)
  if (cell === null) return tr
  const contentEnd = first + cell.nodeSize - 1
  const text = Selection.findFrom(tr.doc.resolve(contentEnd), -1, true)
  if (text !== null && text.from > first) {
    return tr.setSelection(text)
  }
  const { paragraph } = tr.doc.type.schema.nodes
  if (paragraph === undefined) return tr
  tr.insert(contentEnd, paragraph.create())
  return tr.setSelection(TextSelection.create(tr.doc, contentEnd + 1))
}

/**
 * IME が受け取った打鍵か（structured-editor.ts の `keydown` と同じ判定）。`Process` は keyCode 229 に当たり、Android の Chrome は
 * IME の打鍵を `Unidentified` で出すことがある
 */
const isImeKey = (event: KeyboardEvent): boolean =>
  event.isComposing || event.key === 'Process' || event.key === 'Unidentified'

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * 文字を入れるキーか。`key` が 1 つの書記素（名前のキー `Enter`・`Shift` などでない）で、ショートカットの修飾キー（Meta・Ctrl・Alt）が
 * 無いもの。Windows の AltGr の文字は Ctrl+Alt で来るので、AltGr（`AltGraph`）が押されていれば文字のキーとして扱う。
 * Ctrl+Alt のショートカット（`Mod-Alt-1` など）は AltGr ではないので、文字のキーにしない
 */
const isTextKey = (event: KeyboardEvent): boolean =>
  Array.from(graphemes.segment(event.key)).length === 1 &&
  !event.metaKey &&
  (!(event.ctrlKey || event.altKey) || event.getModifierState('AltGraph'))

const isPlainEnter = (event: KeyboardEvent): boolean =>
  event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey

/** `endOfTextblock` に渡す向き */
const TEXTBLOCK_SIDES = {
  horiz: { '-1': 'left', '1': 'right' },
  vert: { '-1': 'up', '1': 'down' },
} as const

/**
 * 選択がセルの中身の `direction` の側の端にあれば、そのセルの位置。文字の選択は、`$head` が文字ブロックの端
 * （`endOfTextblock`。上下は最初・最後の行）にあり、文字ブロックからセルまでのどの段でも最初（最後）の子であるとき。
 * ブロックのノードの選択は、そのブロックからセルまでのどの段でも最初（最後）の子であるとき
 */
const cellAtEdge = (view: EditorView, axis: Axis, direction: Direction): number | undefined => {
  const { selection } = view.state
  let $pos: ResolvedPos
  let depth: number
  const isText = selection instanceof TextSelection
  if (isText) {
    $pos = selection.$head
    depth = $pos.depth - 1
  } else if (selection instanceof NodeSelection && selection.node.isBlock) {
    $pos = direction === -1 ? selection.$from : selection.$to
    depth = $pos.depth
  } else {
    return undefined
  }
  for (; depth > 0; depth -= 1) {
    const parent = $pos.node(depth)
    const index = direction === -1 ? $pos.index(depth) : $pos.indexAfter(depth)
    if (index !== (direction === -1 ? 0 : parent.childCount)) return undefined
    if (parent.type.name === TABLE_CELL) {
      return isText && !view.endOfTextblock(TEXTBLOCK_SIDES[axis][direction]) ? undefined : $pos.before(depth)
    }
  }
  return undefined
}

/** `cellPos` のセルから `axis` の向きの隣のセル。左右は文書の順（行をまたぐ）、上下は同じ列のマス目で決める */
const adjacentCell = (doc: ProseMirrorNode, cellPos: number, axis: Axis, direction: Direction): number | undefined => {
  const $cell = doc.resolve(cellPos)
  if (axis === 'vert') {
    return nextCell($cell, 'vert', direction)?.pos
  }
  const cells = tableCellPositions($cell.node(-1), $cell.before(-1))
  return cells[cells.indexOf(cellPos) + direction]
}

const dispatchSelection = (view: EditorView, selection: Selection): void => {
  view.dispatch(view.state.tr.setSelection(selection).scrollIntoView())
}

/**
 * 表の前（`direction` が -1）・後ろ（1）へ出る。表と同じ親の中に前・後ろのブロックがあれば、その中の最も近い選択できる位置へ移る。
 * 無ければ（表が文書・引用・項目の先頭・末尾にある）、そこに空の段落を作って移る（§4.7.7。文字を打たずに出ると空のブロックのプラグインが消す）
 */
const leaveTable = (view: EditorView, cellPos: number, direction: Direction): boolean => {
  const { state } = view
  const $cell = state.doc.resolve(cellPos)
  const tableDepth = $cell.depth - 1
  const tablePos = $cell.before(tableDepth)
  const $outside = state.doc.resolve(direction === -1 ? tablePos : tablePos + $cell.node(tableDepth).nodeSize)
  const neighbor = direction === -1 ? $outside.nodeBefore : $outside.nodeAfter
  const nearest = Selection.findFrom($outside, direction)
  if (neighbor !== null && nearest !== null) {
    dispatchSelection(view, nearest)
    return true
  }
  const { paragraph } = state.schema.nodes
  const index = $outside.index()
  if (paragraph !== undefined && $outside.parent.canReplaceWith(index, index, paragraph)) {
    const tr = state.tr.insert($outside.pos, paragraph.create())
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, $outside.pos + 1)).scrollIntoView())
    return true
  }
  if (nearest !== null) {
    dispatchSelection(view, nearest)
    return true
  }
  return false
}

/** 修飾キーの無い矢印 */
const arrow = (view: EditorView, axis: Axis, direction: Direction): boolean => {
  const { selection, doc } = view.state
  if (selection instanceof CellSelection) {
    const collapsed = cellEdgeSelection(doc, selection.$headCell.pos, direction === 1 ? 'end' : 'start')
    if (collapsed === null) return false
    dispatchSelection(view, collapsed)
    return true
  }
  if (selection instanceof TextSelection && !selection.empty) return false
  const cellPos = cellAtEdge(view, axis, direction)
  if (cellPos === undefined) return false
  const target = adjacentCell(doc, cellPos, axis, direction)
  if (target === undefined) return leaveTable(view, cellPos, direction)
  const next = cellEdgeSelection(doc, target, direction === 1 ? 'start' : 'end')
  if (next === null) return false
  dispatchSelection(view, next)
  return true
}

/** 選択の起点を囲む最も内側のセルの位置 */
const anchorCellPos = (selection: Selection): number | undefined => cellAround(selection.$anchor)?.pos

/** Shift+矢印 */
const shiftArrow = (view: EditorView, axis: Axis, direction: Direction): boolean => {
  const { selection } = view.state
  if (selection instanceof CellSelection) {
    const $head = nextCell(selection.$headCell, axis, direction)
    // 表の端では選択を変えず、キーも既定の動作に渡さない（文字の選択として表の外へ広げない）
    if ($head !== null) dispatchSelection(view, new CellSelection(selection.$anchorCell, $head))
    return true
  }
  if (!(selection instanceof TextSelection)) return false
  const cellPos = cellAtEdge(view, axis, direction)
  if (cellPos === undefined || anchorCellPos(selection) !== cellPos) return false
  const $cell = view.state.doc.resolve(cellPos)
  const $head = nextCell($cell, axis, direction)
  // 左右で行の端（隣のセルが無い）なら、選択を変えずにキーを止める。ブラウザの既定に渡すと、文書の順の次のセル（次の行）へ
  // 文字の選択が伸びるため。上下で表の端なら、既定の文字の選択（表の外へ伸びる）に任せる
  if ($head === null) return axis === 'horiz'
  dispatchSelection(view, new CellSelection($cell, $head))
  return true
}

/**
 * 別のセルにまたがる文字の選択を、両端のセルの範囲の選択にする（`tableEditing` の `normalizeSelection` は起点のブロックの中に縮める）。ブラウザの既定の
 * 選択（キーやドラッグ）でできた、セルをまたぐ文字の選択のまま消すと、表の形と文字が壊れるため。同じセルの中の選択と、表の外へ伸びる
 * 選択（片方の端が表の外か別の表）は、そのままにする。直す選択が無ければ `null`
 */
const normalizeCrossCellSelection = (state: EditorState): Transaction | null => {
  const { selection } = state
  if (!(selection instanceof TextSelection)) return null
  const $anchor = cellAround(selection.$anchor)
  const $head = cellAround(selection.$head)
  if ($anchor === null || $head === null || $anchor.pos === $head.pos || !inSameTable($anchor, $head)) return null
  return state.tr.setSelection(new CellSelection($anchor, $head))
}

/**
 * セルの範囲の選択の、選んだセルの中身を空の段落 1 つにする（セルは残す）。セルの範囲の選択でなければ `false`。
 * 全部のセルがすでに空でも `true` を返す（キーを止める。ブラウザの既定の削除に渡さない）
 */
const clearSelectedCells = (view: EditorView): boolean => {
  const { state } = view
  const { selection } = state
  const { paragraph } = state.schema.nodes
  if (!(selection instanceof CellSelection) || paragraph === undefined) return false
  const { tr } = state
  selection.forEachCell((cell, pos) => {
    const only = cell.childCount === 1 ? cell.firstChild : null
    if (only?.type === paragraph && only.content.size === 0) return
    tr.replaceWith(tr.mapping.map(pos + 1), tr.mapping.map(pos + cell.nodeSize - 1), paragraph.create())
  })
  if (tr.docChanged) {
    keepCellSelection(tr, selection)
    view.dispatch(tr.scrollIntoView())
  }
  return true
}

/**
 * macOS・iOS の削除のキーの別名で、セルの範囲の選択の中身を消すハンドラ。ほかの OS では何もしない。Tiptap と同じく、キーマップを作る
 * ときに OS を判定し、キーの照合は ProseMirror の `keydownHandler` に任せる（Option+D は `key` が `∂` などで来るが、Tiptap の既定の
 * Keymap と同じく `keyCode` からの名前 `Alt-d` に当てる）。Option+D は macOS の既定では文字の入力だが、Tiptap の既定の Keymap が
 * 削除として扱うので、セルの範囲の選択では別名と同じに中身を消す（#525）
 */
const createMacCellDeleteHandler = (): ((view: EditorView, event: KeyboardEvent) => boolean) => {
  if (!isApplePlatform()) return () => false
  const clear = (_state: EditorState, _dispatch: unknown, view: EditorView | undefined): boolean =>
    view !== undefined && clearSelectedCells(view)
  return keydownHandler(Object.fromEntries([...MAC_BACKSPACE_KEYS, ...MAC_DELETE_KEYS].map((key) => [key, clear])))
}

const createKeyDownHandler = (): ((view: EditorView, event: KeyboardEvent) => boolean) => {
  const macCellDelete = createMacCellDeleteHandler()
  return (view, event) => handleKeyDown(view, event, macCellDelete)
}

const handleKeyDown = (
  view: EditorView,
  event: KeyboardEvent,
  macCellDelete: (view: EditorView, event: KeyboardEvent) => boolean,
): boolean => {
  if (view.composing) return false
  const { selection } = view.state
  const isIme = isImeKey(event)
  // 別名は文字のキーより先に見る。Option+D は配列による文字（`∂` など）で来て、ブラウザが AltGr（`AltGraph`）として報告すると
  // 文字のキーに当たるため
  if (selection instanceof CellSelection && !isIme && macCellDelete(view, event)) return true
  if (selection instanceof CellSelection && (isIme || isTextKey(event) || isPlainEnter(event))) {
    // 選択を替えるだけで、キーは止めない（文字の入力・IME の変換・Enter の既定の動作が、替えた後のカーソルで続く）
    view.dispatch(collapseCellSelection(view.state.tr))
    return false
  }
  if (isIme) return false
  const move = ARROWS.get(event.key)
  if (move !== undefined) {
    if (event.ctrlKey || event.metaKey || event.altKey) return false
    return event.shiftKey ? shiftArrow(view, move.axis, move.direction) : arrow(view, move.axis, move.direction)
  }
  if ((event.key === 'Backspace' || event.key === 'Delete') && !event.altKey) {
    return clearSelectedCells(view)
  }
  return false
}

/**
 * 貼る中身が表（表・行・セル）を含むか。表は `pasteTableIntoTable`（tiptap-table-paste.ts）が扱い、扱えない中身（表と表でない
 * 中身が混ざったもの）は、既定の貼り付けに任せる（表の中に表を入れる変更として拒まれる。§4.7.2）
 */
const isTableSlice = (slice: Slice): boolean => {
  let isTable = false
  unwrapOpenSlice(slice).forEach((node) => {
    if (node.type.name === TABLE || node.type.name === TABLE_ROW || node.type.name === TABLE_CELL) isTable = true
  })
  return isTable
}

/** セルの範囲の選択を左上のセルのカーソルにしてから、文字を入れる */
const insertTextIntoFirstCell = (view: EditorView, text: string): void => {
  view.dispatch(collapseCellSelection(view.state.tr).insertText(text).scrollIntoView())
}

/** マウスのドラッグの起点のセルの位置（ドラッグ中だけ持つ）。`tableEditing` の同じ状態に当たる */
const dragKey = new PluginKey<number | null>('tepstTableDrag')

const cellElementOf = (view: EditorView, target: EventTarget | null): Element | null => {
  for (let node = target instanceof Node ? target : null; node !== null && node !== view.dom; node = node.parentNode) {
    if (node instanceof Element && (node.localName === 'td' || node.localName === 'th')) return node
  }
  return null
}

const cellUnderMouse = (view: EditorView, event: MouseEvent): ResolvedPos | null => {
  const hit = view.posAtCoords({ left: event.clientX, top: event.clientY })
  return hit === null ? null : cellAround(view.state.doc.resolve(hit.pos))
}

/**
 * マウスでの範囲の選択（`tableEditing` の `mousedown` と同じ手順）。セルの中で押して別のセルへ動かすと、押したセルから今のセルまでの
 * セルの範囲の選択にする。Shift を押しながら押すと、今の選択の起点のセルから押したセルまでにする。ドラッグ中は、ブラウザの選択から
 * ProseMirror の選択を作らない（`createSelectionBetween`）
 */
const createMouseHandler = (): {
  readonly mousedown: (view: EditorView, event: MouseEvent) => boolean
  readonly destroy: () => void
} => {
  let removeListeners: (() => void) | undefined
  const mousedown = (view: EditorView, startEvent: MouseEvent): boolean => {
    if (startEvent.button !== 0 || startEvent.ctrlKey || startEvent.metaKey) return false
    const startCell = cellElementOf(view, startEvent.target)
    const setCellSelection = ($anchor: ResolvedPos, event: MouseEvent): void => {
      let $head = cellUnderMouse(view, event)
      const isStarting = dragKey.getState(view.state) == null
      if ($head === null || !inSameTable($anchor, $head)) {
        if (!isStarting) return
        $head = $anchor
      }
      const selection = new CellSelection($anchor, $head)
      if (isStarting || !view.state.selection.eq(selection)) {
        const tr = view.state.tr.setSelection(selection)
        if (isStarting) tr.setMeta(dragKey, $anchor.pos)
        view.dispatch(tr)
      }
    }

    const { selection } = view.state
    const $selectionAnchor = cellAround(selection.$anchor)
    const $clicked = startEvent.shiftKey ? cellUnderMouse(view, startEvent) : null
    if (startEvent.shiftKey && selection instanceof CellSelection) {
      setCellSelection(selection.$anchorCell, startEvent)
      startEvent.preventDefault()
    } else if (
      startEvent.shiftKey &&
      startCell !== null &&
      $selectionAnchor !== null &&
      $clicked !== null &&
      $clicked.pos !== $selectionAnchor.pos
    ) {
      setCellSelection($selectionAnchor, startEvent)
      startEvent.preventDefault()
    } else if (startCell === null) {
      return false
    }

    removeListeners?.()
    const { root } = view
    const stop = (): void => {
      removeListeners?.()
      if (dragKey.getState(view.state) != null) view.dispatch(view.state.tr.setMeta(dragKey, null))
    }
    const move = (event: Event): void => {
      if (!(event instanceof MouseEvent)) return
      const anchor = dragKey.getState(view.state)
      let $anchor: ResolvedPos | null = null
      if (anchor != null) {
        $anchor = view.state.doc.resolve(anchor)
      } else if (cellElementOf(view, event.target) !== startCell) {
        $anchor = cellUnderMouse(view, startEvent)
        if ($anchor === null) {
          stop()
          return
        }
      }
      if ($anchor !== null) setCellSelection($anchor, event)
    }
    root.addEventListener('mouseup', stop)
    root.addEventListener('dragstart', stop)
    root.addEventListener('mousemove', move)
    removeListeners = () => {
      root.removeEventListener('mouseup', stop)
      root.removeEventListener('dragstart', stop)
      root.removeEventListener('mousemove', move)
      removeListeners = undefined
    }
    return false
  }
  return { mousedown, destroy: () => removeListeners?.() }
}

const drawSelectedCells = (state: EditorState): DecorationSet | null => {
  const { selection } = state
  if (!(selection instanceof CellSelection)) return null
  const decorations: Decoration[] = []
  selection.forEachCell((cell, pos) => {
    decorations.push(Decoration.node(pos, pos + cell.nodeSize, { class: SELECTED_CELL_CLASS }))
  })
  return DecorationSet.create(state.doc, decorations)
}

/**
 * 表の中のキー操作とセルの範囲の選択のプラグイン。`createTepstExtensions` の並びでブロックのキー（tiptap-block-keymap.ts）より後ろに
 * 置くので、そのキーマップより先に呼ばれる（セルの範囲の選択の Enter・Backspace・Delete を先に扱うため）
 */
export const createTableEditingExtension = (runAsHistoryStep: RunAsHistoryStep = (run) => run()): AnyExtension =>
  Extension.create({
    name: 'tepstTableEditing',
    addProseMirrorPlugins: () => {
      const mouse = createMouseHandler()
      return [
        new Plugin<number | null>({
          key: dragKey,
          state: {
            init: () => null,
            apply: (tr, current) => {
              const meta: unknown = tr.getMeta(dragKey)
              if (meta !== undefined) return typeof meta === 'number' ? meta : null
              if (current === null || !tr.docChanged) return current
              const { deleted: isDeleted, pos } = tr.mapping.mapResult(current)
              return isDeleted ? null : pos
            },
          },
          view: () => ({ destroy: mouse.destroy }),
          appendTransaction: (_transactions, _oldState, newState) => normalizeCrossCellSelection(newState),
          props: {
            decorations: drawSelectedCells,
            handleKeyDown: createKeyDownHandler(),
            handleTextInput: (view, _from, _to, text) => {
              if (!(view.state.selection instanceof CellSelection)) return false
              insertTextIntoFirstCell(view, text)
              return true
            },
            handlePaste: (view, _event, slice) => {
              const pasted = pasteTableIntoTable(view.state, slice)
              if (pasted !== undefined) {
                // 表の形を変えるので、表の command と同じく Undo の 1 段にする（§4.7.6）
                runAsHistoryStep(() => {
                  view.dispatch(pasted.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
                  return true
                })
                return true
              }
              if (!(view.state.selection instanceof CellSelection) || isTableSlice(slice)) return false
              const tr = collapseCellSelection(view.state.tr).replaceSelection(slice)
              view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
              return true
            },
            createSelectionBetween: (view) => (dragKey.getState(view.state) == null ? null : view.state.selection),
            // eslint-disable-next-line @typescript-eslint/naming-convention -- ProseMirror の設定の名前
            handleDOMEvents: {
              mousedown: mouse.mousedown,
              beforeinput: (view, event) => {
                if (view.composing || !(view.state.selection instanceof CellSelection)) return false
                if (event.inputType === 'insertText' && event.data !== null && event.data !== '') {
                  // ProseMirror は文字の入力を DOM の変更から読むので、DOM を替えさせずに自分で入れる
                  event.preventDefault()
                  insertTextIntoFirstCell(view, event.data)
                  return true
                }
                if (event.inputType === 'insertText' || event.inputType === 'insertCompositionText') {
                  // IME の変換は止められないので、変換が始まる前に選択だけを替える
                  view.dispatch(collapseCellSelection(view.state.tr))
                }
                return false
              },
            },
          },
        }),
      ]
    },
  })
