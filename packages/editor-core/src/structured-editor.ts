// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#111)
//
// 構造化エディタ（Tiptap）を DocStore につないで画面の要素に取り付ける（04 §4.1・§4.2・§6）。
// 正本は DocStore の TepstDocument で、Tiptap はその表示と編集の手段である（ADR-0005）。

import { Editor, Extension } from '@tiptap/core'
import { Fragment, Slice } from '@tiptap/pm/model'
import { AllSelection, NodeSelection, Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { dropPoint } from '@tiptap/pm/transform'

import { createBlockId } from './block-id'
import { createChangeScheduler } from './change-scheduler'
import { createCurrentParagraphExtension } from './current-paragraph'
import { mountDisplayMathCaret } from './display-math-caret'
import { createEditingMarks } from './editing-marks'
import { createEditorCommands, isTableCommand } from './editor-commands'
import { getEditorContext } from './editor-context'
import {
  createFigurePlaces,
  createFigureTargets,
  figurePositionOf,
  prepareFigureCaption,
  prepareFigureInsertion,
  prepareFigureUpdate,
  readFigureValue,
  selectedFigureNode,
} from './figure-editing'
import {
  createMathTargets,
  mathMode,
  prepareMathInsertion,
  selectedMath,
  toMathStyle,
  trackPointerPress,
} from './math-editing'
import {
  caretAfterMath,
  createMathPunctuation,
  moveAcrossProjectedPunctuation,
  splitTrailingPunctuation,
} from './math-punctuation'
import { createMathVerticalNavigation } from './math-vertical-navigation'
import {
  createRawTypstTargets,
  findRawTypstPosition,
  isRawTypstNode,
  prepareRawTypstInsertion,
  selectedRawTypst,
} from './raw-typst-editing'
import {
  BLOCK_KIND_NAMES,
  createTepstExtensions,
  fromProseMirror,
  isSameDocumentContent,
  toProseMirrorContent,
} from './tiptap-adapter'
import { TEPST_MIME, createTepstClipboard } from './tiptap-clipboard'
import { checkEmptyBlocks, selectionWithoutEmptyBlocks } from './tiptap-empty-blocks'
import { FIGURE, createFigureLabelSource, isFigureNode } from './tiptap-figure'
import { TEXT_MARK_DEFINITIONS } from './tiptap-inline'
import { createMathNodeViews, readMathAttrs } from './tiptap-math'
import { readRawTypstAttrs } from './tiptap-raw-typst'
import { TABLE_CELL, TABLE_ROW, flattenNestedTableHtml } from './tiptap-table'
import { cellDepthAt } from './tiptap-table-structure'

import type { AssetUrlSource } from './asset-urls'
import type { ChangeScheduler } from './change-scheduler'
import type { DocStore, EditorSelection } from './doc-store'
import type { EditorCommand, EditorCommandName, EditorHistory } from './editor-commands'
import type { EditorContext, EditorContextPoint } from './editor-context'
import type {
  FigureInsertion,
  FigurePlace,
  FigureRange,
  FigureTarget,
  FigureUpdate,
  FigureValue,
  ImageFilesRequest,
} from './figure-editing'
import type { MathInsertCommand, MathOpenRequest, MathTarget, MathUpdateResult, MathValue } from './math-editing'
import type { MathUpdateOptions } from './math-punctuation'
import type { RawTypstOpenRequest, RawTypstTarget } from './raw-typst-editing'
import type { CreateBlockId } from './tiptap-adapter'
import type { FigureLabels } from './tiptap-figure'
import type { TableChangeRejection } from './tiptap-table'
import type { MathRenderRequest, MathRenderResult, TepstDocument } from '@tepst/platform'
import type { AnyExtension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'
import type { EditorProps, EditorView } from '@tiptap/pm/view'

/**
 * ProseMirror が既定の動作を止める（`captureKeyDown`）キーの `keyCode`。Ctrl（macOS では ⌘）だけを押した B・I・Y・Z で、
 * contenteditable の既定の太字・斜体・Undo・Redo を止めるためのものである
 */
const PROSEMIRROR_CAPTURED_KEY_CODES: ReadonlySet<number> = new Set([66, 73, 89, 90])

/**
 * 動いている OS が macOS（と iPadOS）か。prosemirror-view が `captureKeyDown` の修飾キーを決めるのと同じ判定にする
 * （`navigator.platform` が Mac、または タッチできる AppleWebKit）
 */
const isProseMirrorMac = (): boolean =>
  typeof navigator !== 'undefined' &&
  (/Mac/u.test(navigator.platform) || (/AppleWebKit/u.test(navigator.userAgent) && navigator.maxTouchPoints > 2))

/**
 * ProseMirror が既定の動作を止める、アプリのショートカットのキーか（#436）。ProseMirror が止めると、アプリ全体のリスナー
 * （packages/app の `MainScreen.vue`）はほかが扱ったキーとみなして何もしないので、`edit.toggleBold`・`edit.undo` などが効かない。
 * 修飾キーは、ProseMirror と同じく PC で Ctrl だけ、macOS で ⌘ だけである。macOS の Ctrl だけの B などは、ProseMirror が
 * Emacs 風のカーソルの移動に使うので、そのまま渡す。キーは ProseMirror と同じく `keyCode` で見る（`key` は配列や Shift で変わる）
 */
const isProseMirrorCapturedShortcut = (event: KeyboardEvent): boolean => {
  const isMac = isProseMirrorMac()
  const isModOnly =
    (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- ProseMirror の captureKeyDown と同じ判定にする
  return isModOnly && PROSEMIRROR_CAPTURED_KEY_CODES.has(event.keyCode)
}

/**
 * Ctrl（macOS では ⌘）+ Enter を、アプリ全体のリスナー（`table.addRowAfter`。04 §4.7.8）へ通すか（#384）。ProseMirror は、キーマップが
 * 扱わなかった Enter を `captureKeyDown` で止めるので、アプリのリスナーがほかが扱ったキーとみなして何もしない。ProseMirror のキーが
 * 扱うのは、コードブロックの中（コードブロックを抜ける。`exitCode` は選択の両端が同じコードブロックにあるときだけ動く）と、
 * 選択中の `RawTypst`・図（後ろに段落を作る。#494）だけなので、それ以外では渡さない（段落とコードブロックにまたがる範囲は、向きによらずアプリへ通す）。
 * 表のセルの中で `RawTypst`・図を選んでいるときも ProseMirror に渡すので、行は足さずに段落を作る
 */
const isModEnterForApp = (view: EditorView, event: KeyboardEvent): boolean => {
  const isMac = isProseMirrorMac()
  const isModOnly =
    (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- ProseMirror の captureKeyDown と同じく keyCode で見る
  if (!isModOnly || event.keyCode !== 13) return false
  const { selection } = view.state
  const isInOneCodeBlock =
    selection.$head.parent.type.spec.code === true && selection.$head.sameParent(selection.$anchor)
  return !isInOneCodeBlock && selectedRawTypst(selection) === undefined && selectedFigureNode(selection) === undefined
}

/** `beforeinput` の履歴の操作と、履歴の操作の対応 */
const HISTORY_ACTIONS: ReadonlyMap<string, (history: EditorHistory) => void> = new Map([
  [
    'historyUndo',
    (history: EditorHistory) => {
      history.undo()
    },
  ],
  [
    'historyRedo',
    (history: EditorHistory) => {
      history.redo()
    },
  ],
])

/** 文書変更の通知の debounce（04 §6.1 の試作 S2 と同じ値） */
const NOTIFY_DELAY_MS = 150

export interface StructuredEditorOptions {
  /** 新しいブロックの `id` を作る関数。既定は 05 §4.3 の生成器（`createBlockId`）。テストで差し替える */
  readonly createBlockId?: CreateBlockId
  /** 文書変更の通知の debounce（ミリ秒）。テストで短くする */
  readonly notifyDelayMs?: number
  readonly showEditingMarks?: boolean
  /**
   * 図の画像の URL（#490）。図の NodeView（#491）が、表示している間だけ借りる。URL の作り方と解放は呼び出し側が持つ。
   * 無ければ図は画像を出さず、「画像が無い」の文言を出す
   */
  readonly assetUrls?: AssetUrlSource
  /** 図の NodeView に出す文言（読み込み中・画像が無い）。i18n は呼び出し側が持つ */
  readonly figureLabels?: Partial<FigureLabels>
  /** 本文の数式を組版する。エンジンの実装とキャッシュは呼び出し側が持つ */
  readonly renderMath?: (request: MathRenderRequest) => Promise<MathRenderResult>
  /** 選択した数式を編集する合図。通知だけで文書は変更しない */
  readonly onMathOpen?: (request: MathOpenRequest) => void
  /** 選択した RawTypst ブロックを編集する合図。通知だけで文書は変更しない */
  readonly onRawTypstOpen?: (request: RawTypstOpenRequest) => void
  /**
   * 図の編集パネルを開く合図（図の画像のクリック・図を選んで Enter。#494）。通知だけで文書は変更しない。
   * 渡さなければ、画像のクリックは図を選ぶだけで、図を選んで Enter は後ろに段落を作る（04 §4.3.1）
   */
  readonly onFigureOpen?: (target: FigureTarget) => void
  /**
   * 画像のファイルのドロップ・貼り付けを受け取る（#493）。通知だけで文書は変更しない。取り込みと挿入（`insertFigure` に `place` を渡す）は
   * 呼び出し側が行う。渡さなければ、画像の貼り付けは扱わず（文字・HTML の貼り付けのまま）、ファイルのドロップは何もしない
   * （どちらの場合も、ファイルのドロップで画面がファイルへ移動しないように、既定の動作は止める）
   */
  readonly onImageFiles?: (request: ImageFilesRequest) => void
  /** セル内に表を作る入力や、補正セルが多すぎる入力を受け入れなかったときに呼ぶ */
  readonly onTableChangeRejected?: (reason: TableChangeRejection) => void
  /**
   * エディタの内容か選択範囲が変わるたび（ProseMirror の transaction のたび）と、IME の変換中かどうかが替わりうるとき
   * （`compositionstart`・`compositionend`・`blur` の後）に呼ぶ。通知待ちの変更を処理したときも呼ぶ。
   * ツールバーの有効状態と、組版が使える文書が確定したかを取り直す合図に使う（04 §5）
   */
  readonly onEditorChange?: () => void
}

export interface StructuredEditor {
  /** 文書や選択範囲を変えず、編集中の記号を表示・非表示にする */
  readonly setEditingMarksVisible: (isVisible: boolean) => void
  /** 通知と同じ IME の判定。裏の組版も未確定の文書を使わない */
  readonly isComposing: () => boolean
  /** 正本への通知を待つ編集があるか */
  readonly hasPendingChanges: () => boolean
  /** 取り外す。待っている変更は DocStore に入れてから壊す */
  readonly destroy: () => void
  /** 図の NodeView の文言を差し替える（言語の切り替え）。表示中の図にも反映する。省いた文言は空にする */
  readonly setFigureLabels: (labels: Partial<FigureLabels>) => void
  /** 編集の command（editor-commands.ts）をいま実行できるか。Action の `canRun` に使う */
  readonly canRunCommand: (name: EditorCommandName) => boolean
  /** トグルなら現在の選択・入力位置で有効かを返す */
  readonly commandPressed: (name: EditorCommandName) => boolean | undefined
  /** 編集の command を実行する。数式の挿入は対象を返し、ほかの command は成功時に `true` を返す */
  readonly runCommand: {
    (command: MathInsertCommand): MathTarget | false
    (command: Exclude<EditorCommand, MathInsertCommand>): boolean
    (command: EditorCommand): MathTarget | boolean
  }
  /**
   * 式の内容を差し替え、Undo の独立した段にする。
   * 更新して段を作ったなら `'updated'`、元の式と同じ内容で段を作らなかったなら `'unchanged'`、
   * 対象が無効か IME の変換中なら `'invalid'` を返す。
   * `shouldMoveTrailingPunctuation` が `true` なら、`src` の末尾の句読点（文書の `settings.math.trailingPunctuation`）を `src` から除き、
   * 式の直後にテキストとして入れる（同じ Undo の段。04 §4.4）。式に誤りが無いかは呼び出し側が確かめて渡す。
   * `shouldPreserveSelection` が `false`（既定）で、式がまだ選ばれていれば、同じ transaction でキャレットを式の後ろ
   * （直後の句読点の後ろ）へ移す（#639）
   */
  readonly updateMath: (target: MathTarget, value: MathValue, options?: MathUpdateOptions) => MathUpdateResult
  /**
   * 対象の式がまだ選ばれていれば、キャレットを式の後ろ（直後に句読点があればその後ろ）へ移す。文書と履歴は変えない。
   * 編集部品をキーボードで閉じたとき（確定で文書が変わらなかった場合と取り消し）に使う。選択がほかへ移っていたら
   * （確定を待つ間のクリックなど）動かさない。IME の変換中・対象が無効なら何もしない。移したら `true`（04 §4.4。#639）
   */
  readonly placeCaretAfterMath: (target: MathTarget) => boolean
  /**
   * 本文でクリックの途中か（mousedown から mouseup まで。ドラッグ・キー入力・窓のフォーカスの喪失で終わる）。
   * 本文へフォーカスが移ったときに、クリックかキーボード（Tab など）かを分けるために使う（04 §4.4。#639）
   */
  readonly isPointerPressed: () => boolean
  /**
   * 対象の式がまだ文書にあるか。式の削除・置換・Undo・Redo・`load` で `false` になる（`updateMath` が `'invalid'` を返す条件のうち、対象の失効だけ）。
   * 失効は transaction の中で決まるので、`onEditorChange` で確かめれば遅れない
   */
  readonly hasMath: (target: MathTarget) => boolean
  /** 式を 1 つ選んでいて、その編集部品を開けるか（IME の変換中は開けない）。Action の `canRun` に使う */
  readonly canOpenSelectedMath: () => boolean
  /** 選んでいる式の編集部品を開く（式を選んで Enter と同じく `onMathOpen` を呼ぶ）。開けなければ `false`（#319） */
  readonly openSelectedMath: () => boolean
  /** 現在の選択位置に RawTypst ブロックを挿入できるか */
  readonly canInsertRawTypst: () => boolean
  /** 空の RawTypst ブロックを挿入し、その対象を返す */
  readonly insertRawTypst: () => RawTypstTarget | false
  /** RawTypst ブロックの内容を差し替え、Undo の独立した段にする。無変更なら履歴を増やさず `true` を返す */
  readonly updateRawTypst: (target: RawTypstTarget, src: string) => boolean
  /** 対象の RawTypst ブロックがまだ文書にあるか */
  readonly hasRawTypst: (target: RawTypstTarget) => boolean
  /** ブロック ID が現在の RawTypst を指せば、その編集対象を返す */
  readonly findRawTypst: (blockId: string) => RawTypstTarget | undefined
  /** 編集対象を選択して現在のソースを返す。本文にフォーカスは移さない */
  readonly selectRawTypst: (target: RawTypstTarget) => RawTypstOpenRequest | undefined
  /** RawTypst ブロックを 1 つ選んでいて、その編集欄を開けるか */
  readonly canOpenSelectedRawTypst: () => boolean
  /** 選んでいる RawTypst ブロックの編集欄を開く。開けなければ `false` */
  readonly openSelectedRawTypst: () => boolean
  /** 現在の選択位置に図を挿入できるか（IME の変換中はできない） */
  readonly canInsertFigure: () => boolean
  /**
   * 図を挿入して選び、その対象を返す。`width` を省くと本文の幅の 50%、`align` を省くと中央、キャプションは無し（#487 の 4）。
   * 選択は図で置き換える（選んだ図・範囲も置き換わる）。キャプションの中の選択では、その図の後ろに置く。Undo の独立した 1 段にする。
   * `place`（`onImageFiles` の場所）を渡すと、選択ではなくその場所に入れ、場所を入れた図の直後へ進める（複数の画像を順に並べる）。
   * 場所が無くなっていたら（返した・文書を作り直した）`false`
   */
  readonly insertFigure: (insertion: FigureInsertion, place?: FigurePlace) => FigureTarget | false
  /** `onImageFiles` で渡した場所を返す（使い終えたら呼ぶ）。返した後の `insertFigure` は `false` になる */
  readonly releaseFigurePlace: (place: FigurePlace) => void
  /** `onImageFiles` で渡した場所がまだ有効か（返した・文書を作り直した（開く・新規・Undo）後は `false`） */
  readonly hasFigurePlace: (place: FigurePlace) => boolean
  /** 図の幅・配置を変え、Undo の独立した 1 段にする。無変更なら履歴を増やさず `true` を返す。対象が無効か変換中なら `false` */
  readonly updateFigure: (target: FigureTarget, update: FigureUpdate) => boolean
  /** 図にキャプションを足して、カーソルを中に置く。あれば中へ移るだけ。対象が無効か変換中なら `false` */
  readonly addFigureCaption: (target: FigureTarget) => boolean
  /** 対象の図がまだ文書にあるか */
  readonly hasFigure: (target: FigureTarget) => boolean
  /** 対象の図の今の値 */
  readonly readFigure: (target: FigureTarget) => FigureValue | undefined
  /** 選んでいる図（図そのものか、キャプションの中の選択）の対象。無ければ `undefined` */
  readonly selectedFigure: () => FigureTarget | undefined
  /**
   * 対象の図そのものを選ぶ（キャプションの中の選択からパネルを開いたときに、編集中の図に選択の枠を付けて見せるため。#494）。
   * 本文にフォーカスは移さない。対象が無効か変換中なら `false`
   */
  readonly selectFigure: (target: FigureTarget) => boolean
  /** メニューを開く位置と選択の種類を返す。座標を渡したときはクリック先に選択を合わせる。 */
  readonly getContext: (point?: EditorContextPoint) => EditorContext | undefined
  /** エディタにフォーカスを戻す。選択範囲は変えない（ツールバー・ダイアログを操作した後に、続けて打てるようにする） */
  readonly focus: () => void
}

/**
 * DocStore の履歴の操作。メニューの「元に戻す」（`beforeinput`）と Action（`edit.undo`・`edit.redo`）が使う。
 * 変換中は何もしない（04 §6.1）。待っている変更（debounce の途中）は流してから判定する（打った直後でも取り消せるように）
 */
const createHistory = (docStore: DocStore, scheduler: ChangeScheduler): EditorHistory => ({
  canUndo: () => !scheduler.isComposing() && (scheduler.hasPending() || docStore.getSnapshot().canUndo),
  // 待っている変更を流すと、やり直しの履歴は消える
  canRedo: () => !scheduler.isComposing() && !scheduler.hasPending() && docStore.getSnapshot().canRedo,
  undo: () => {
    if (scheduler.isComposing()) {
      return false
    }
    scheduler.flush()
    if (!docStore.getSnapshot().canUndo) {
      return false
    }
    docStore.undo()
    return true
  },
  redo: () => {
    if (scheduler.isComposing()) {
      return false
    }
    scheduler.flush()
    if (!docStore.getSnapshot().canRedo) {
      return false
    }
    docStore.redo()
    return true
  },
})

/**
 * 履歴に積む選択範囲。Undo/Redo では空の文字ブロックの無い AST からエディタの内容を作り直すので、
 * 空のブロックを消した文書の位置にする（#193）
 */
const toEditorSelection = (editor: Editor): EditorSelection => selectionWithoutEmptyBlocks(editor.state)

/**
 * 文書を変える transaction の直前の選択範囲を、`onBefore` に知らせるプラグイン。
 * view の `update` は、transaction（と、プラグインが足した transaction）を適用した後に 1 回呼ばれ、`prevState` が適用前の状態である。
 * スケジューラの待ち（debounce・IME）の状態に頼らず、イベントの順序に左右されない
 */
const createSelectionBeforeExtension = (onBefore: (state: EditorState) => void): AnyExtension =>
  Extension.create({
    name: 'tepstSelectionBefore',
    addProseMirrorPlugins: () => [
      new Plugin({
        key: new PluginKey('tepstSelectionBefore'),
        view: () => ({
          update: (view, prevState) => {
            if (view.state.doc !== prevState.doc) onBefore(prevState)
          },
        }),
      }),
    ],
  })

/**
 * 文書全体の選択（`AllSelection`）になってしまう選択を、最初の図の選択に替える。キャプションの無い図だけの文書では、カーソルを置ける
 * 位置が無いので、ProseMirror は文書全体を選ぶ。そのまま文字を打つと図が消えるので、図を選ぶ（#491）
 */
const avoidAllSelection = (doc: ProseMirrorNode, selection: Selection): Selection => {
  if (!(selection instanceof AllSelection)) return selection
  let figure: number | undefined
  doc.descendants((node, position) => {
    if (figure !== undefined) return false
    if (isFigureNode(node)) figure = position
    return figure === undefined
  })
  return figure === undefined ? selection : NodeSelection.create(doc, figure)
}

/**
 * 文書を開いたときの選択範囲。文書の先頭に置く（#193 の決定 5。ブロックが無ければ、空の本文の代わりに置いた段落の中になる）
 */
const selectStart = (editor: Editor): void => {
  const { doc } = editor.state
  editor.view.dispatch(editor.state.tr.setSelection(avoidAllSelection(doc, Selection.atStart(doc))))
}

type AtomClickHandler = NonNullable<EditorProps['handleClickOn']>

const restoreSelection = (editor: Editor, selection: EditorSelection | undefined): void => {
  if (selection === undefined) {
    return
  }
  const { doc } = editor.state
  const clamp = (position: number): number => Math.min(Math.max(position, 0), doc.content.size)
  if (selection.kind === 'cell') {
    const anchor = clamp(selection.anchor)
    const head = clamp(selection.head)
    const anchorNode = doc.nodeAt(anchor)
    const headNode = doc.nodeAt(head)
    if (anchorNode?.type.name === TABLE_CELL && headNode?.type.name === TABLE_CELL) {
      const $anchor = doc.resolve(anchor)
      const $head = doc.resolve(head)
      if (
        $anchor.depth >= 2 &&
        $anchor.depth === $head.depth &&
        $anchor.parent.type.name === TABLE_ROW &&
        $head.parent.type.name === TABLE_ROW &&
        $anchor.before(-1) === $head.before(-1)
      ) {
        editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(doc, anchor, head)))
        return
      }
    }
  }
  const next = TextSelection.between(doc.resolve(clamp(selection.anchor)), doc.resolve(clamp(selection.head)))
  editor.view.dispatch(editor.state.tr.setSelection(avoidAllSelection(doc, next)))
}

/**
 * `element` に Tiptap を取り付け、DocStore とつなぐ。
 *
 * - 編集は debounce して `docStore.commit` で入れる。IME の変換中は止める（`createChangeScheduler`）。
 * - DocStore の文書が外から替わったら（Undo/Redo・開く）、エディタの内容と選択範囲を替える。
 * - Undo/Redo の履歴は DocStore が持つので、Tiptap（prosemirror-history）の履歴は使わない（04 §4.2）。
 */
export const mountStructuredEditor = (
  element: HTMLElement,
  docStore: DocStore,
  options: StructuredEditorOptions = {},
): StructuredEditor => {
  // エディタに表示している文書。自分で commit したものと外から来たものを見分けるために持つ
  const createId = options.createBlockId ?? createBlockId
  let shownDocument: TepstDocument = docStore.getSnapshot().document

  // scheduler は editor のイベントから呼ぶので、editor より先に作る。editor は後から入れる
  let editorRef: Editor | undefined
  let displayMathCaret: ReturnType<typeof mountDisplayMathCaret> | undefined
  const targets = createMathTargets()
  const rawTypstTargets = createRawTypstTargets()
  const figureTargets = createFigureTargets()
  const figurePlaces = createFigurePlaces()

  // まだ DocStore に入れていない変更が始まる直前の選択範囲（Undo で戻す）。空なら、次に文書を変える transaction で入れる
  let pendingBefore: EditorSelection | undefined

  const commitDocument = (editor: Editor, isIsolated: boolean): boolean => {
    const next = fromProseMirror(editor.state.doc, shownDocument, createId)
    const selectionBefore = pendingBefore
    pendingBefore = undefined
    // 空のブロックを作った・消しただけの操作は、Undo の履歴に残さない（#193 の決定 7）
    if (isSameDocumentContent(next, shownDocument)) return false
    shownDocument = next
    docStore.commit(shownDocument, {
      selection: toEditorSelection(editor),
      ...(selectionBefore === undefined ? {} : { selectionBefore }),
      isIsolated,
    })
    return true
  }

  const scheduler = createChangeScheduler({
    delayMs: options.notifyDelayMs ?? NOTIFY_DELAY_MS,
    isViewComposing: () => editorRef?.view.composing ?? false,
    onFlush: ({ isAfterComposition }) => {
      if (editorRef !== undefined) {
        commitDocument(editorRef, isAfterComposition)
        // IME の取り消しなどで DocStore が変わらなくても、通知待ちが終わったことを知らせる。
        options.onEditorChange?.()
      }
    },
  })

  const history = createHistory(docStore, scheduler)

  /**
   * 変換中かどうかが替わったことを知らせる。Undo/Redo を実行できるかは変換中かで変わるが、確定（`compositionend`）では
   * transaction が来ないことがある（変換中の transaction で文書が既に替わっているため）。ProseMirror は自分の
   * `compositionend` の扱いで `view.composing` を下ろすので、その後（このイベントの処理の後）に知らせる
   */
  const notifyCompositionChange = (): void => {
    queueMicrotask(() => {
      displayMathCaret?.update()
      if (editorRef !== undefined) {
        // 変換の間は残した空のキャプションを、変換が終わったら調べ直す（tiptap-empty-blocks.ts）
        if (!scheduler.isComposing()) checkEmptyBlocks(editorRef.view)
        options.onEditorChange?.()
      }
    })
  }

  const handleInputSignal = (isComposing: boolean): void => {
    const isPreviouslyComposing = scheduler.isComposing()
    scheduler.handleInputSignal(isComposing)
    if (isPreviouslyComposing !== scheduler.isComposing()) notifyCompositionChange()
  }

  const math = createMathNodeViews(element.ownerDocument, toMathStyle(shownDocument), options.renderMath)
  const punctuation = createMathPunctuation(shownDocument.settings.math.trailingPunctuation)
  const editingMarks = createEditingMarks(
    options.showEditingMarks ?? false,
    () => shownDocument.settings.math.trailingPunctuation,
  )
  const moveAcrossMath = createMathVerticalNavigation()
  const openMath = (position: number): void => {
    if (editorRef === undefined || options.onMathOpen === undefined) return
    const request = targets.request(editorRef.state.doc, position)
    if (request !== undefined) options.onMathOpen(request)
  }
  const openRawTypst = (position: number): void => {
    if (editorRef === undefined || options.onRawTypstOpen === undefined) return
    const request = rawTypstTargets.request(editorRef.state.doc, position)
    if (request !== undefined) options.onRawTypstOpen(request)
  }
  const openFigure = (position: number): void => {
    if (editorRef === undefined || options.onFigureOpen === undefined) return
    const target = figureTargets.request(editorRef.state.doc, position)
    if (target !== undefined) options.onFigureOpen(target)
  }
  /**
   * 数式・RawTypst のクリックで、そのノードを選択して編集を開く。図の画像のクリックでは図を選び、編集パネルを開く（#494）。
   * IME の変換中は開かない
   */
  const handleAtomClickOn: AtomClickHandler = (view, _position, node, nodePosition, event, isDirect) => {
    if (isFigureNode(node)) {
      // キャプションの中のクリックはキャプションのノードが直接のノードになるので、ここに来るのは画像の部分のクリックである
      if (event.button !== 0 || !isDirect) return false
      if (scheduler.isComposing()) return true
      const selection = NodeSelection.create(view.state.doc, nodePosition)
      if (!selection.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(selection))
      // 選択を移すと空の段落が消え、図の位置が変わることがある
      const selected = selectedFigureNode(view.state.selection)
      if (selected !== undefined) openFigure(selected.from)
      return true
    }
    const isMath = mathMode(node) !== undefined
    const isRawTypst = isRawTypstNode(node)
    if (event.button !== 0 || !isDirect || (!isMath && !isRawTypst)) return false
    if (scheduler.isComposing()) return true
    const selection = NodeSelection.create(view.state.doc, nodePosition)
    if (!selection.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(selection))
    if (isMath) {
      // 選択を移すと空の段落が消え、式の位置も変わることがある
      const selected = selectedMath(view.state.selection)
      if (selected !== undefined) openMath(selected.from)
    } else {
      const selected = selectedRawTypst(view.state.selection)
      if (selected !== undefined) openRawTypst(selected.from)
    }
    return true
  }
  /** 続けてのクリック。Shift を押したクリック（選択を広げる）では、単独のクリックと同じく開かない */
  const handleRepeatedAtomClickOn: AtomClickHandler = (view, position, node, nodePosition, event, isDirect) =>
    !event.shiftKey && handleAtomClickOn(view, position, node, nodePosition, event, isDirect)
  /**
   * 数式の挿入・表の command・最後のセルの Tab で行を足す操作は、実行の前に通知待ちの変更（打った文字など）を流し、
   * 結果を Undo の独立した段にする（04 §4.4・§4.7.6・§4.7.7）。
   * IME の変換中は通知待ちの変更を流せないので、ほかの command と同じく実行するだけにする。
   * キー（tiptap-block-keymap.ts）からも呼ぶので、エディタを作る前に定義し、エディタは `editorRef` から読む
   */
  const runAsHistoryStep = (run: () => boolean): boolean => {
    const current = editorRef
    if (current === undefined || scheduler.isComposing()) return run()
    scheduler.flush()
    if (!run()) return false
    commitDocument(current, true)
    // いまの変更は入れたので、通知待ちの印を下ろす（後から同じ変更をもう一度入れようとしない）
    scheduler.discard()
    options.onEditorChange?.()
    return true
  }

  const clipboard = createTepstClipboard(createId, () => docStore.getSnapshot().assets?.id ?? null)

  /** 画像として扱うファイル（メディアタイプが `image/` のもの。形式の検査は取り込みが行う） */
  const imageFilesOf = (data: DataTransfer): File[] =>
    Array.from(data.files).filter((file) => file.type.startsWith('image/'))

  /** `range` に図を入れられるかを確かめてから、取り込みを呼び出し側に頼む */
  const requestImageFiles = (view: EditorView, files: readonly File[], range: FigureRange): void => {
    const onImageFiles = options.onImageFiles
    if (onImageFiles === undefined || files.length === 0) return
    if (prepareFigureInsertion(view.state, { asset: '' }, range) === undefined) return
    onImageFiles({ files, place: figurePlaces.create(range) })
  }

  /**
   * 画像の貼り付け（04 §4.6）。クリップボードに文字（`text/plain`）か Tepst の独自形式があれば、画像は採らず、文字・HTML の貼り付けに
   * 任せる（表計算・ワープロは文字・HTML と一緒に表示用の画像を載せるため）。画像だけのとき（画面の写し・ブラウザの画像のコピー）に、
   * 選択の位置（セルの範囲の選択では、左上のセルの末尾）へ入れるよう頼む。IME の変換中は何もしない
   */
  const handleImagePaste = (view: EditorView, event: ClipboardEvent): boolean => {
    const data = event.clipboardData
    if (options.onImageFiles === undefined || data == null) return false
    const files = imageFilesOf(data)
    if (files.length === 0 || data.getData('text/plain').trim() !== '' || data.getData(TEPST_MIME) !== '') return false
    event.preventDefault()
    if (view.composing || scheduler.isComposing() || !view.editable) return true
    const { selection } = view.state
    let range: FigureRange = { from: selection.from, to: selection.to }
    if (selection instanceof CellSelection) {
      let first = Number.POSITIVE_INFINITY
      selection.forEachCell((_cell, position) => {
        first = Math.min(first, position)
      })
      const cell = view.state.doc.nodeAt(first)
      if (cell === null) return true
      const contentEnd = first + cell.nodeSize - 1
      range = { from: contentEnd, to: contentEnd }
    }
    requestImageFiles(view, files, range)
    return true
  }

  /**
   * ファイルのドロップ。エディタの中のドラッグ（`view.dragging`）とファイルの無いドロップは ProseMirror に任せる。
   * ファイルがあれば既定の動作（画面がファイルへ移動する）を止め、画像だけを、ドロップした位置に近いブロックの境目へ入れるよう頼む
   * （段落を分けない。ProseMirror のブロックのドロップと同じ `dropPoint`）。画像以外のファイルは無視する。IME の変換中は何もしない
   */
  const handleFileDrop = (view: EditorView, event: DragEvent): boolean => {
    const data = event.dataTransfer
    if (view.dragging !== null || data == null || data.files.length === 0) return false
    event.preventDefault()
    if (view.composing || scheduler.isComposing() || !view.editable) return true
    const files = imageFilesOf(data)
    const figure = view.state.schema.nodes[FIGURE]
    const hit = view.posAtCoords({ left: event.clientX, top: event.clientY })
    if (files.length === 0 || figure === undefined || hit === null) return true
    const slice = new Slice(Fragment.from(figure.create()), 0, 0)
    const position = dropPoint(view.state.doc, hit.pos, slice) ?? hit.pos
    requestImageFiles(view, files, { from: position, to: position })
    return true
  }

  const figureLabels = createFigureLabelSource(options.figureLabels)
  const editor = new Editor({
    element,
    extensions: [
      ...createTepstExtensions(createId, {
        ...(options.onTableChangeRejected === undefined
          ? {}
          : { onTableChangeRejected: options.onTableChangeRejected }),
        runAsHistoryStep,
        figure: {
          ...(options.assetUrls === undefined ? {} : { images: options.assetUrls }),
          labels: figureLabels,
        },
        isComposing: () => scheduler.isComposing(),
      }),
      math.extension,
      punctuation.extension,
      editingMarks.extension,
      createCurrentParagraphExtension(),
      createSelectionBeforeExtension((state) => {
        pendingBefore ??= selectionWithoutEmptyBlocks(state)
      }),
    ],
    content: toProseMirrorContent(shownDocument, createId),
    // マークの Markdown 風の入力規則（`**太字**` など。tiptap-inline.ts の `TEXT_MARK_DEFINITIONS`）と、ブロックの入力規則
    // （`# ` で見出し・`1. ` で番号付きリストなど。tiptap-adapter.ts の `BLOCK_KINDS`）のために、マークとブロックの拡張だけで有効にする（#186・#187）。
    // 貼り付けの変換（paste rules）は使わない
    enableInputRules: [...TEXT_MARK_DEFINITIONS.map((definition) => definition.name), ...BLOCK_KIND_NAMES],
    enablePasteRules: false,
    editorProps: {
      clipboardTextSerializer: clipboard.clipboardTextSerializer,
      transformCopied: clipboard.transformCopied,
      transformPasted: clipboard.transformPasted,
      handlePaste: clipboard.handlePaste,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- ProseMirror の設定の名前
      transformPastedHTML: (html, view) =>
        flattenNestedTableHtml(clipboard.transformPastedHtml(html, view), element.ownerDocument),
      handleClickOn: handleAtomClickOn,
      // ProseMirror は 500ms 以内の近いクリックを、mousedown の時点でダブルクリック・トリプルクリックとして扱い、`handleClickOn` を呼ばない。
      // 扱ったことにすると mousedown の既定の動作が止まり、フォーカスが編集部品に残る（本文に移ると画面が編集を確定して閉じる。04 §4.4）
      handleDoubleClickOn: handleRepeatedAtomClickOn,
      handleTripleClickOn: handleRepeatedAtomClickOn,
      handleKeyDown: (view, event) => {
        if (
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.isComposing ||
          scheduler.isComposing()
        ) {
          return false
        }
        if (view.editable && (event.key === 'ArrowLeft' || event.key === 'ArrowUp')) {
          const { selection, schema } = view.state
          if (selection instanceof NodeSelection && selection.node.isBlock && selection.node.isAtom) {
            const { $from } = selection
            const { paragraph } = schema.nodes
            // 表のセルの端では、表の矢印キーでセルや表の外へ移る（04 §4.7.7）。
            if (
              $from.nodeBefore === null &&
              cellDepthAt($from) === undefined &&
              paragraph !== undefined &&
              $from.parent.canReplaceWith(0, 0, paragraph)
            ) {
              const tr = view.state.tr.insert($from.pos, paragraph.create())
              view.dispatch(tr.setSelection(TextSelection.create(tr.doc, $from.pos + 1)).scrollIntoView())
              return true
            }
          }
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
          const rawTypstSelection = selectedRawTypst(view.state.selection)
          if (rawTypstSelection !== undefined) {
            const $after = view.state.doc.resolve(rawTypstSelection.to)
            // 表のセルの中では、表のキー（tiptap-table-editing.ts）が表の後ろへ出る（セルの中に段落を作らない。04 §4.7.7）
            if (Selection.findFrom($after, 1) === null && cellDepthAt($after) === undefined) {
              const paragraph = view.state.schema.nodes.paragraph
              if (paragraph !== undefined && $after.parent.canReplaceWith($after.index(), $after.index(), paragraph)) {
                const tr = view.state.tr.insert(rawTypstSelection.to, paragraph.create())
                tr.setSelection(TextSelection.create(tr.doc, rawTypstSelection.to + 1))
                view.dispatch(tr)
                return true
              }
            }
          }
        }
        if (event.key === 'ArrowUp') return moveAcrossMath(view, -1)
        if (event.key === 'ArrowDown') return moveAcrossMath(view, 1)
        if (event.key === 'ArrowLeft') return moveAcrossProjectedPunctuation(view, -1)
        if (event.key === 'ArrowRight') return moveAcrossProjectedPunctuation(view, 1)
        if (event.key !== 'Enter') return false
        const mathSelection = selectedMath(view.state.selection)
        if (mathSelection !== undefined) {
          openMath(mathSelection.from)
          return true
        }
        const rawTypstSelection = selectedRawTypst(view.state.selection)
        if (rawTypstSelection !== undefined) {
          openRawTypst(rawTypstSelection.from)
          return true
        }
        // 図を選んで Enter は編集パネルを開く（#494）。開く先が無ければ、ブロックのキー（後ろに段落を作る）に任せる
        const figureSelection = selectedFigureNode(view.state.selection)
        if (figureSelection !== undefined && options.onFigureOpen !== undefined) {
          openFigure(figureSelection.from)
          return true
        }
        return false
      },
      // eslint-disable-next-line @typescript-eslint/naming-convention -- ProseMirror の設定の名前
      handleDOMEvents: {
        copy: clipboard.copyOrCut,
        cut: clipboard.copyOrCut,
        paste: (view, event) => handleImagePaste(view, event) || clipboard.notePaste(view, event),
        drop: handleFileDrop,
        mousedown: (view, event) => {
          // ProseMirror は mousedown の後で変換を終えるため、数式や RawTypst を開くかはその前に判定する
          if (!scheduler.isComposing() || event.button !== 0) return false
          const hit = view.posAtCoords({ left: event.clientX, top: event.clientY })
          if (hit === null || hit.inside < 0) return false
          const targetNode = view.state.doc.nodeAt(hit.inside)
          return mathMode(targetNode) !== undefined || isRawTypstNode(targetNode) || isFigureNode(targetNode)
        },
        compositionstart: () => {
          scheduler.handleCompositionStart()
          notifyCompositionChange()
          return false
        },
        compositionupdate: () => {
          const isPreviouslyComposing = scheduler.isComposing()
          scheduler.handleCompositionUpdate()
          if (isPreviouslyComposing !== scheduler.isComposing()) notifyCompositionChange()
          return false
        },
        compositionend: () => {
          scheduler.handleCompositionEnd()
          notifyCompositionChange()
          return false
        },
        input: (_view, event) => {
          handleInputSignal(event instanceof InputEvent && event.isComposing)
          return false
        },
        keydown: (view, event) => {
          // IME が受け取った打鍵は isComposing か、key が Process（keyCode 229 に当たる）になる。
          // Android の Chrome は IME の打鍵を isComposing=false・key=Unidentified で出すことがあるので、変換中の扱いにする
          // （観測 4 の解除は input・blur に任せる）
          const isImeKey = event.isComposing || event.key === 'Process' || event.key === 'Unidentified'
          handleInputSignal(isImeKey)
          // ProseMirror が既定の動作を止めるショートカットは、ProseMirror に渡さず（`true` を返すと ProseMirror の keydown の扱いを
          // 飛ばす）、既定の動作も止めずに、アプリ全体のリスナーへ通す（#436）。どのキーマップもこれらのキーを扱わない。
          // アプリが扱わなかったときのブラウザの既定の書式は `beforeinput` で止め、Undo・Redo は DocStore の履歴で行う
          if (!isImeKey) return isProseMirrorCapturedShortcut(event) || isModEnterForApp(view, event)
          // IME に Tab を渡す。表のセルの移動・行の追加（tiptap-block-keymap.ts）とリストの上げ下げを動かさない（04 §4.7.7）
          if (event.key === 'Tab') return true
          // IME に Enter を渡す。既定の atom のキーマップも動かさない
          return (
            event.key === 'Enter' &&
            (selectedMath(view.state.selection) !== undefined ||
              selectedRawTypst(view.state.selection) !== undefined ||
              selectedFigureNode(view.state.selection) !== undefined)
          )
        },
        blur: () => {
          // 打鍵せずにマウスで別の場所を操作したときも、取り残された変換中の印を下ろす（観測 4）
          scheduler.handleInputSignal(false)
          notifyCompositionChange()
          return false
        },
        beforeinput: (_view, event) => {
          // ブラウザ・OS のメニューの「元に戻す」も DocStore の履歴で行う（prosemirror-history と同じ扱い）
          if (!(event instanceof InputEvent)) {
            return false
          }
          // ブラウザの既定の書式（Ctrl+B などの太字・斜体、`execCommand` の書式）は、ProseMirror の文書を通らずに DOM だけを
          // 書き換えるので止める。書式は Action（`edit.toggleBold` など）で行う（#436）
          if (event.inputType.startsWith('format')) {
            event.preventDefault()
            return true
          }
          const action = HISTORY_ACTIONS.get(event.inputType)
          if (action === undefined) {
            return false
          }
          // prosemirror-history を使わないので、ブラウザの既定の Undo には任せない。
          // ブラウザの編集の履歴は ProseMirror の状態と合わず、DOM だけを書き換えてしまうため。変換中は何もしない（`createHistory` が判定する）
          event.preventDefault()
          action(history)
          return true
        },
      },
    },
    onUpdate: () => {
      scheduler.handleUpdate()
      // transaction の通知は update より先なので、通知待ちの印を立てた後にも知らせる。
      options.onEditorChange?.()
    },
    onTransaction: ({ transaction, appendedTransactions }) => {
      displayMathCaret?.update()
      targets.map(transaction)
      rawTypstTargets.map(transaction)
      figureTargets.map(transaction)
      figurePlaces.map(transaction)
      for (const appended of appendedTransactions) {
        targets.map(appended)
        rawTypstTargets.map(appended)
        figureTargets.map(appended)
        figurePlaces.map(appended)
      }
      options.onEditorChange?.()
    },
  })
  editorRef = editor
  // キャプションの無い図だけの文書では、最初の選択が文書全体になる。打った文字で図が消えないよう、図を選ぶ
  if (editor.state.selection instanceof AllSelection) {
    editor.view.dispatch(editor.state.tr.setSelection(avoidAllSelection(editor.state.doc, editor.state.selection)))
  }
  displayMathCaret = mountDisplayMathCaret(editor.view, scheduler.isComposing)
  const pointerPress = trackPointerPress(editor.view)
  const commands = createEditorCommands(editor, history)

  const detach = docStore.attachEditor(() => {
    scheduler.flush()
  })

  const unsubscribe = docStore.subscribe((info) => {
    const { document, selection, canUndo, canRedo } = docStore.getSnapshot()
    if (document === shownDocument && info !== 'load') {
      return
    }
    const previousDocument = shownDocument
    shownDocument = document
    math.setStyle(toMathStyle(document))
    punctuation.setPunctuation(editor.view, document.settings.math.trailingPunctuation)
    // 本文が変わっていない変更（文書設定の変更やその Undo/Redo）では、選択範囲と再利用された数式 NodeView を保つ
    if (
      document.body === previousDocument.body &&
      info !== 'load' &&
      !scheduler.hasPending() &&
      !scheduler.isComposing()
    ) {
      return
    }
    targets.clear()
    rawTypstTargets.clear()
    figureTargets.clear()
    figurePlaces.clear()
    editor.commands.setContent(toProseMirrorContent(document, createId), { emitUpdate: false })
    // 作り直す前の内容の変更（変換中で流せなかったもの）を、新しい文書に入れない
    scheduler.discard()
    // 作り直しの transaction で入った選択範囲も捨てる。新しい文書の最初の編集から取り直す
    pendingBefore = undefined
    // 履歴が無ければ、開いた（`load`）文書なので先頭を選択する。Undo で開いた時点に戻ったときは Redo の履歴があるので、
    // 選択範囲を持たない段でも今の位置のままにする
    if (selection === undefined && !canUndo && !canRedo) {
      selectStart(editor)
    } else {
      restoreSelection(editor, selection)
    }
  })

  function runCommand(command: MathInsertCommand): MathTarget | false
  function runCommand(command: Exclude<EditorCommand, MathInsertCommand>): boolean
  function runCommand(command: EditorCommand): MathTarget | boolean
  function runCommand(command: EditorCommand): MathTarget | boolean {
    if (command === 'toggleMathDisplay' && scheduler.isComposing()) return false
    if (typeof command === 'string' || command.type === 'setLink' || command.type === 'insertTable') {
      return isTableCommand(command) ? runAsHistoryStep(() => commands.run(command)) : commands.run(command)
    }
    if (editorRef === undefined || scheduler.isComposing()) return false
    const hasInserted = runAsHistoryStep(() => {
      const insertion = prepareMathInsertion(editor.state, command)
      if (insertion === undefined) return false
      const { transaction, position } = insertion
      transaction.setNodeAttribute(position, 'id', createId())
      editor.view.dispatch(transaction)
      return true
    })
    if (!hasInserted) return false
    const selected = selectedMath(editor.state.selection)
    return selected === undefined ? false : (targets.request(editor.state.doc, selected.from)?.target ?? false)
  }

  /** `position` の式が選ばれたまま（編集を開いたときの選択）か */
  const isMathSelected = (position: number): boolean => selectedMath(editor.state.selection)?.from === position

  return {
    setEditingMarksVisible: (isVisible) => {
      editingMarks.setVisible(editor.view, isVisible)
    },
    setFigureLabels: (labels) => {
      figureLabels.set(labels)
    },
    destroy: () => {
      scheduler.flush(true)
      scheduler.dispose()
      unsubscribe()
      detach()
      targets.clear()
      rawTypstTargets.clear()
      figureTargets.clear()
      figurePlaces.clear()
      editorRef = undefined
      displayMathCaret?.destroy()
      displayMathCaret = undefined
      pointerPress.destroy()
      editor.destroy()
      math.disconnect()
    },
    isComposing: scheduler.isComposing,
    hasPendingChanges: scheduler.hasPending,
    commandPressed: commands.pressed,
    canRunCommand: (name) => {
      if (name === 'toggleMathDisplay' && scheduler.isComposing()) return false
      if (name !== 'insertMathInline' && name !== 'insertMathDisplay') return commands.canRun(name)
      return (
        editorRef !== undefined &&
        !scheduler.isComposing() &&
        prepareMathInsertion(editor.state, { type: name, syntax: 'typst' }) !== undefined
      )
    },
    runCommand,
    updateMath: (
      target,
      { src, syntax },
      { shouldMoveTrailingPunctuation = false, shouldPreserveSelection = false, shouldPlaceAtClick = false } = {},
    ) => {
      if (editorRef === undefined || scheduler.isComposing() || targets.positionOf(target) === undefined) {
        return 'invalid'
      }
      scheduler.flush()
      const position = targets.positionOf(target)
      if (position === undefined) return 'invalid'
      const node = editor.state.doc.nodeAt(position)
      if (node === null) return 'invalid'
      const previous = readMathAttrs(node)
      const moved = shouldMoveTrailingPunctuation
        ? splitTrailingPunctuation(src, shownDocument.settings.math.trailingPunctuation)
        : undefined
      const nextSrc = moved?.body ?? src
      if (moved === undefined && previous.src === nextSrc && previous.syntax === syntax) return 'unchanged'
      const isSelected = isMathSelected(position)
      // 本文のクリックで確定するときは、クリックの位置を文書を替える前の表示で読む（式の表示の大きさが替わる前）
      const clicked = shouldPlaceAtClick && isSelected ? pointerPress.clickedTextPosition() : undefined
      const tr = editor.state.tr.setNodeAttribute(position, 'src', nextSrc).setNodeAttribute(position, 'syntax', syntax)
      // 句読点は式と同じマークで直後に入れる（式の直後で打ったときと同じ）。属性の変更では位置が変わらない
      if (moved !== undefined) {
        tr.insert(position + node.nodeSize, editor.schema.text(moved.punctuation, node.marks))
      }
      // 式が選ばれたままだと、続けて打った字で式が置き換わる。確定と同じ段に入れ、Redo でもこの位置に戻す（#639）
      if (!shouldPreserveSelection && isSelected) {
        const caret = caretAfterMath(tr.doc, position, shownDocument.settings.math.trailingPunctuation)
        tr.setSelection(TextSelection.create(tr.doc, caret))
      } else if (clicked !== undefined) {
        // 文書を替えると、ブラウザが置いたクリックのキャレットが失われるので、ここで置く
        tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(clicked))))
      }
      editor.view.dispatch(tr.setMeta('preventUpdate', true))
      return commitDocument(editor, true) ? 'updated' : 'unchanged'
    },
    placeCaretAfterMath: (target) => {
      if (editorRef === undefined || scheduler.isComposing()) return false
      const position = targets.positionOf(target)
      if (position === undefined || !isMathSelected(position)) return false
      const { state } = editor
      const caret = caretAfterMath(state.doc, position, shownDocument.settings.math.trailingPunctuation)
      editor.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, caret)).scrollIntoView())
      return true
    },
    isPointerPressed: () => pointerPress.isPressed(),
    hasMath: (target) => editorRef !== undefined && targets.positionOf(target) !== undefined,
    canOpenSelectedMath: () =>
      editorRef !== undefined && !scheduler.isComposing() && selectedMath(editor.state.selection) !== undefined,
    openSelectedMath: () => {
      if (editorRef === undefined || scheduler.isComposing()) return false
      const selection = selectedMath(editor.state.selection)
      if (selection === undefined) return false
      openMath(selection.from)
      return true
    },
    canInsertRawTypst: () =>
      editorRef !== undefined && !scheduler.isComposing() && prepareRawTypstInsertion(editor.state) !== undefined,
    insertRawTypst: () => {
      if (editorRef === undefined || scheduler.isComposing()) return false
      const insertion = prepareRawTypstInsertion(editor.state)
      if (insertion === undefined) return false
      const { transaction, position } = insertion
      transaction.setNodeAttribute(position, 'id', createId())
      editor.view.dispatch(transaction)
      const selected = selectedRawTypst(editor.state.selection)
      return selected === undefined
        ? false
        : (rawTypstTargets.request(editor.state.doc, selected.from)?.target ?? false)
    },
    updateRawTypst: (target, src) => {
      if (editorRef === undefined || scheduler.isComposing() || rawTypstTargets.positionOf(target) === undefined) {
        return false
      }
      scheduler.flush()
      const position = rawTypstTargets.positionOf(target)
      if (position === undefined) return false
      const node = editor.state.doc.nodeAt(position)
      if (node === null || !isRawTypstNode(node)) return false
      if (readRawTypstAttrs(node).src === src) return true
      editor.view.dispatch(editor.state.tr.setNodeAttribute(position, 'src', src).setMeta('preventUpdate', true))
      commitDocument(editor, true)
      return true
    },
    hasRawTypst: (target) => editorRef !== undefined && rawTypstTargets.positionOf(target) !== undefined,
    findRawTypst: (blockId) => {
      if (editorRef === undefined) return undefined
      const doc = editor.state.doc
      const position = findRawTypstPosition(doc, blockId)
      return position === undefined ? undefined : rawTypstTargets.request(doc, position)?.target
    },
    selectRawTypst: (target) => {
      if (editorRef === undefined || scheduler.isComposing()) return undefined
      const position = rawTypstTargets.positionOf(target)
      if (position === undefined) return undefined
      const { state } = editor
      const selection = NodeSelection.create(state.doc, position)
      editor.view.dispatch(state.tr.setSelection(selection).scrollIntoView())
      // 選択を移すと空の段落が消え、ブロックの位置が変わることがある。
      const selected = selectedRawTypst(editor.state.selection)
      const request = selected === undefined ? undefined : rawTypstTargets.request(editor.state.doc, selected.from)
      return request?.target === target ? request : undefined
    },
    canOpenSelectedRawTypst: () =>
      editorRef !== undefined && !scheduler.isComposing() && selectedRawTypst(editor.state.selection) !== undefined,
    openSelectedRawTypst: () => {
      if (editorRef === undefined || scheduler.isComposing()) return false
      const selection = selectedRawTypst(editor.state.selection)
      if (selection === undefined) return false
      openRawTypst(selection.from)
      return true
    },
    canInsertFigure: () =>
      editorRef !== undefined &&
      !scheduler.isComposing() &&
      prepareFigureInsertion(editor.state, { asset: '' }) !== undefined,
    insertFigure: (insertion, place) => {
      if (editorRef === undefined || scheduler.isComposing()) return false
      if (place !== undefined && figurePlaces.rangeOf(place) === undefined) return false
      let target: FigureTarget | undefined
      runAsHistoryStep(() => {
        // 通知待ちの変更を流した後の位置で入れる
        const range = place === undefined ? undefined : figurePlaces.rangeOf(place)
        if (place !== undefined && range === undefined) return false
        const prepared = prepareFigureInsertion(editor.state, insertion, range)
        if (prepared === undefined) return false
        const { transaction, position } = prepared
        transaction.setNodeAttribute(position, 'id', createId())
        // ファイル選択でもドロップ・貼り付けでも、入れた図を見える位置まで送る（段落の末尾で入れると、図は画面の外に出うる。#495）
        editor.view.dispatch(transaction.scrollIntoView())
        // 選択を移すと空の段落が消え、図の位置が変わることがある
        const selected = figurePositionOf(editor.state.selection)
        target = selected === undefined ? undefined : figureTargets.request(editor.state.doc, selected)
        const node = selected === undefined ? null : editor.state.doc.nodeAt(selected)
        if (place !== undefined && selected !== undefined && node !== null) {
          figurePlaces.moveTo(place, selected + node.nodeSize)
        }
        return true
      })
      return target ?? false
    },
    releaseFigurePlace: (place) => {
      figurePlaces.release(place)
    },
    hasFigurePlace: (place) => editorRef !== undefined && figurePlaces.rangeOf(place) !== undefined,
    updateFigure: (target, update) => {
      if (editorRef === undefined || scheduler.isComposing() || figureTargets.positionOf(target) === undefined) {
        return false
      }
      scheduler.flush()
      const position = figureTargets.positionOf(target)
      if (position === undefined) return false
      if (!isFigureNode(editor.state.doc.nodeAt(position))) return false
      const transaction = prepareFigureUpdate(editor.state, position, update)
      if (transaction === undefined) return true
      editor.view.dispatch(transaction.setMeta('preventUpdate', true))
      commitDocument(editor, true)
      return true
    },
    addFigureCaption: (target) => {
      if (editorRef === undefined || scheduler.isComposing()) return false
      const position = figureTargets.positionOf(target)
      const transaction = position === undefined ? undefined : prepareFigureCaption(editor.state, position)
      if (transaction === undefined) return false
      editor.view.dispatch(transaction)
      return true
    },
    hasFigure: (target) => editorRef !== undefined && figureTargets.positionOf(target) !== undefined,
    readFigure: (target) => {
      if (editorRef === undefined) return undefined
      const position = figureTargets.positionOf(target)
      const node = position === undefined ? null : editor.state.doc.nodeAt(position)
      return node !== null && isFigureNode(node) ? readFigureValue(node) : undefined
    },
    selectedFigure: () => {
      if (editorRef === undefined) return undefined
      const position = figurePositionOf(editor.state.selection)
      return position === undefined ? undefined : figureTargets.request(editor.state.doc, position)
    },
    selectFigure: (target) => {
      if (editorRef === undefined || scheduler.isComposing()) return false
      const position = figureTargets.positionOf(target)
      if (position === undefined || !isFigureNode(editor.state.doc.nodeAt(position))) return false
      const selection = NodeSelection.create(editor.state.doc, position)
      if (!selection.eq(editor.state.selection))
        editor.view.dispatch(editor.state.tr.setSelection(selection).scrollIntoView())
      return figureTargets.positionOf(target) !== undefined
    },
    getContext: (point) =>
      editorRef === undefined || scheduler.isComposing() ? undefined : getEditorContext(editor.view, point),
    focus: () => {
      // Tiptap の `commands.focus()` は transaction を作って選択範囲を替えうるので、ビューのフォーカスだけを戻す
      if (editorRef !== undefined && !editor.view.hasFocus()) editor.view.focus()
    },
  }
}
