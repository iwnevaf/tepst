// 初版: Claude Code / claude-opus-5-5 / 2026-11-10 (#113)
//
// Action（app-core の `edit.*`）から呼ぶ編集の command（04 §1.1・§4.2）。
//
// - キーと同じ操作は、キーと同じ command を呼ぶ。マークは `toggleMark`、リスト・引用・
//   コードブロックの Shift+Enter は tiptap-block-keymap.ts の command を使う。型を替えても `id` を保つ（05 §4.3）。
// - `canRun` は、同じ command を画面に反映しない transaction で実際に試した結果である（`dryRun`）。Tiptap の `can()` は
//   途中の command の変更を後の command に渡さないので、見出しをリストにする（段落にしてからリストにする）ような組み合わせを誤って
//   実行できないと判定する。実行するときも先に試し、実行できない command の途中までの変更を画面に反映しない。
// - Undo/Redo は DocStore の履歴で行う（04 §4.2）。履歴の操作は structured-editor.ts から `EditorHistory` として受け取る。

import { CommandManager, isMarkActive } from '@tiptap/core'
import { Selection, TextSelection } from '@tiptap/pm/state'

import { mathMode, selectedMath } from './math-editing'
import {
  BLOCKQUOTE,
  BULLET_LIST,
  CODE_BLOCK,
  HEADING,
  HORIZONTAL_RULE,
  ORDERED_LIST,
  PAGE_BREAK,
  TITLE,
  setParagraphsKeepingId,
  shiftEnterInCodeBlock,
  toggleBlockquote,
  toggleListKeepingId,
  toggleTextblockKeepingId,
} from './tiptap-block-keymap'
import { canPlaceDisplayMath } from './tiptap-math'
import { LINK_MARK, readAttr } from './tiptap-schema'
import { TABLE_COMMANDS, isHeaderColumnActive, isHeaderRowActive } from './tiptap-table-commands'
import { DEFAULT_TABLE_SIZE, TABLE_STRUCTURE_COMMANDS, insertTable } from './tiptap-table-structure'

import type { MathInsertCommand, MathInsertCommandName } from './math-editing'
import type { TableCommandName } from './tiptap-table-commands'
import type { TableStructureCommandName } from './tiptap-table-structure'
import type { ParagraphAlign } from '@tepst/platform'
import type { CommandProps, Editor } from '@tiptap/core'

/** 編集の command の名前。`canRunCommand` は引数の要る command（`setLink`・`insertTable`）も名前だけで判定する */
type StandardEditorCommandName =
  | 'undo'
  | 'redo'
  | 'toggleBold'
  | 'toggleItalic'
  | 'toggleUnderline'
  | 'toggleStrike'
  | 'toggleCode'
  | 'toggleMathDisplay'
  | 'toggleBulletList'
  | 'toggleOrderedList'
  | 'toggleBlockquote'
  | 'toggleTitle'
  | 'toggleHeading1'
  | 'toggleHeading2'
  | 'toggleHeading3'
  | 'setParagraph'
  | 'toggleCodeBlock'
  | 'setHardBreak'
  | 'setLink'
  | 'unsetLink'
  | 'insertHorizontalRule'
  | 'insertPageBreak'
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'
  | 'alignJustify'
  | 'alignDefault'
  | TableCommandName
  | TableStructureCommandName

/** 実行する編集の command。引数の要るものはオブジェクトで渡す */
type StandardEditorCommand =
  | Exclude<StandardEditorCommandName, 'setLink' | 'insertTable'>
  | { readonly type: 'setLink'; readonly url: string }
  /** 大きさを省略すると 3 行 3 列。行か列が 1 未満か整数でなければ何もしない（04 §4.7.6） */
  | { readonly type: 'insertTable'; readonly rows?: number; readonly columns?: number }

export type EditorCommandName = StandardEditorCommandName | MathInsertCommandName
export type EditorCommand = StandardEditorCommand | MathInsertCommand

/** DocStore の履歴の操作。変換中は何もしない。待っている変更を流してから判定する */
export interface EditorHistory {
  readonly canUndo: () => boolean
  readonly canRedo: () => boolean
  /** 取り消したら `true` */
  readonly undo: () => boolean
  /** やり直したら `true` */
  readonly redo: () => boolean
}

type TiptapCommand = (props: CommandProps) => boolean

/** 範囲を選んでいて、そこにリンクのマークを付けられるか。URL は見ない（`describe` は引数を持たないため） */
const canSetLinkMark: TiptapCommand = ({ tr, commands }) => !tr.selection.empty && commands.setMark(LINK_MARK)

/**
 * 中身を持たないブロック（水平線・改ページ）を入れ、その後ろで最初に文字を打てる位置にカーソルを移す。後ろに文字を打てる位置が
 * 無ければ、直後に段落を作ってそこに移す。入れたブロックが選ばれたままだと、次に打った文字で消えてしまうため。
 * Tiptap の `setHorizontalRule` は、後ろがテキストブロック以外のブロックならそのブロックを選ぶ（次に打った文字でそれが消える）ので、
 * そこは合わせない（エージェント決定 / 2026-11-11 / PR #201）
 */
const insertLeafBlock =
  (typeName: typeof HORIZONTAL_RULE | typeof PAGE_BREAK): TiptapCommand =>
  ({ tr, commands }) => {
    if (!commands.insertContent({ type: typeName })) {
      return false
    }
    const end = tr.selection.to
    const $end = tr.doc.resolve(end)
    const next = Selection.findFrom($end, 1, true)
    const paragraph = tr.doc.type.schema.nodes.paragraph
    if (next !== null) {
      tr.setSelection(next)
    } else if (paragraph !== undefined && $end.parent.canReplaceWith($end.index(), $end.index(), paragraph)) {
      tr.insert(end, paragraph.create())
      tr.setSelection(TextSelection.create(tr.doc, end + 1))
    }
    return true
  }

/** 選択範囲に含まれるすべての段落の `align` を設定する（`null` で文書設定の既定に戻す） */
const setParagraphAlign =
  (align: ParagraphAlign | null): TiptapCommand =>
  ({ tr, dispatch }) => {
    const paragraph = tr.doc.type.schema.nodes.paragraph
    if (paragraph === undefined) {
      return false
    }
    const { from, to } = tr.selection
    let hasParagraph = false
    tr.doc.nodesBetween(from, to, (node, position) => {
      if (node.type === paragraph) {
        hasParagraph = true
        if (dispatch !== undefined && readAttr(node, 'align') !== align) {
          tr.setNodeAttribute(position, 'align', align)
        }
        return false
      }
      return true
    })
    return hasParagraph
  }

/** Undo/Redo と `setLink` 以外の command。`insertTable` は既定の大きさで、名前だけの判定（`canRun`）に使う */
const TIPTAP_COMMANDS: Readonly<
  Record<Exclude<StandardEditorCommandName, 'undo' | 'redo' | 'setLink'>, TiptapCommand>
> = {
  toggleBold: ({ commands }) => commands.toggleMark('bold'),
  toggleItalic: ({ commands }) => commands.toggleMark('italic'),
  toggleUnderline: ({ commands }) => commands.toggleMark('underline'),
  toggleStrike: ({ commands }) => commands.toggleMark('strike'),
  toggleCode: ({ commands }) => commands.toggleMark('code'),
  toggleMathDisplay: ({ tr, state, dispatch }) => {
    const selection = selectedMath(state.selection)
    if (selection === undefined) return false
    const { node, $from, from } = selection
    const isDisplay = mathMode(node) === 'display'
    if (!isDisplay && !canPlaceDisplayMath($from.parent, node.marks)) return false
    if (dispatch !== undefined) tr.setNodeAttribute(from, 'display', !isDisplay)
    return true
  },
  toggleBulletList: toggleListKeepingId(BULLET_LIST),
  toggleOrderedList: toggleListKeepingId(ORDERED_LIST),
  toggleBlockquote,
  toggleTitle: toggleTextblockKeepingId(TITLE),
  toggleHeading1: toggleTextblockKeepingId(HEADING, { level: 1 }),
  toggleHeading2: toggleTextblockKeepingId(HEADING, { level: 2 }),
  toggleHeading3: toggleTextblockKeepingId(HEADING, { level: 3 }),
  setParagraph: setParagraphsKeepingId,
  toggleCodeBlock: toggleTextblockKeepingId(CODE_BLOCK),
  // Shift+Enter と同じ。コードブロックの中では改行の文字、ほかでは改行ノード（tiptap-inline.ts の `hardBreak` のキー）
  setHardBreak: (props) => shiftEnterInCodeBlock(props) || props.commands.insertContent({ type: 'hardBreak' }),
  // カーソルがリンクの中にあれば、リンク全体を外す
  unsetLink: ({ state, commands }) =>
    isMarkActive(state, LINK_MARK) && commands.unsetMark(LINK_MARK, { extendEmptyMarkRange: true }),
  insertHorizontalRule: insertLeafBlock(HORIZONTAL_RULE),
  insertPageBreak: insertLeafBlock(PAGE_BREAK),
  alignLeft: setParagraphAlign('left'),
  alignCenter: setParagraphAlign('center'),
  alignRight: setParagraphAlign('right'),
  alignJustify: setParagraphAlign('justify'),
  alignDefault: setParagraphAlign(null),
  ...TABLE_COMMANDS,
  ...TABLE_STRUCTURE_COMMANDS,
}

const TABLE_COMMAND_NAMES: ReadonlySet<string> = new Set([
  ...Object.keys(TABLE_COMMANDS),
  ...Object.keys(TABLE_STRUCTURE_COMMANDS),
])

/** 表の command（04 §4.7.6）か。実行するたびに、それだけで Undo の 1 段にする（structured-editor.ts の `runAsHistoryStep`） */
export const isTableCommand = (command: EditorCommand): boolean =>
  TABLE_COMMAND_NAMES.has(typeof command === 'string' ? command : command.type)

export interface EditorCommands {
  readonly canRun: (name: StandardEditorCommandName) => boolean
  readonly pressed: (name: EditorCommandName) => boolean | undefined
  /** 実行して、文書か選択範囲を変えたら `true`。実行できなければ何もせず `false` */
  readonly run: (command: StandardEditorCommand) => boolean
}

// 現在の選択範囲と、カーソル位置で次に入力する文字のマークを Tiptap に判定させる。
const PRESSED_COMMANDS: Partial<Record<EditorCommandName, (editor: Editor) => boolean>> = {
  toggleBold: (editor) => editor.isActive('bold'),
  toggleItalic: (editor) => editor.isActive('italic'),
  toggleUnderline: (editor) => editor.isActive('underline'),
  toggleStrike: (editor) => editor.isActive('strike'),
  toggleCode: (editor) => editor.isActive('code'),
  toggleMathDisplay: ({ state }) => {
    const selection = selectedMath(state.selection)
    return selection === undefined ? false : mathMode(selection.node) === 'display'
  },
  toggleBulletList: (editor) => editor.isActive(BULLET_LIST),
  toggleOrderedList: (editor) => editor.isActive(ORDERED_LIST),
  toggleBlockquote: (editor) => editor.isActive(BLOCKQUOTE),
  toggleTitle: (editor) => editor.isActive(TITLE),
  toggleHeading1: (editor) => editor.isActive(HEADING, { level: 1 }),
  toggleHeading2: (editor) => editor.isActive(HEADING, { level: 2 }),
  toggleHeading3: (editor) => editor.isActive(HEADING, { level: 3 }),
  toggleCodeBlock: (editor) => editor.isActive(CODE_BLOCK),
  toggleHeaderRow: isHeaderRowActive,
  toggleHeaderColumn: isHeaderColumnActive,
}

/** command を、画面に反映しない transaction で試す（`CommandManager` に状態を渡すと dispatch しない） */
const dryRun = (editor: Editor, command: TiptapCommand): boolean =>
  new CommandManager({ editor, state: editor.state }).commands.command(command)

/** 試してから実行する。実行できなければ何もしない */
const runChecked = (editor: Editor, command: TiptapCommand): boolean =>
  dryRun(editor, command) && editor.commands.command(command)

export const createEditorCommands = (editor: Editor, history: EditorHistory): EditorCommands => ({
  pressed: (name) => PRESSED_COMMANDS[name]?.(editor),
  canRun: (name) => {
    switch (name) {
      case 'undo':
        return history.canUndo()
      case 'redo':
        return history.canRedo()
      case 'setLink':
        return dryRun(editor, canSetLinkMark)
      default:
        return dryRun(editor, TIPTAP_COMMANDS[name])
    }
  },
  run: (command) => {
    if (typeof command !== 'string') {
      if (command.type === 'insertTable') {
        const { rows = DEFAULT_TABLE_SIZE, columns = DEFAULT_TABLE_SIZE } = command
        return runChecked(editor, insertTable(rows, columns))
      }
      // 許さない URL（04 §4.2。#166）なら、`setLink` は何もせず `false` を返す。エラーにはしない
      const { url } = command
      return dryRun(editor, canSetLinkMark) && runChecked(editor, ({ commands }) => commands.setLink(url))
    }
    switch (command) {
      case 'undo':
        return history.undo()
      case 'redo':
        return history.redo()
      default:
        return runChecked(editor, TIPTAP_COMMANDS[command])
    }
  },
})
