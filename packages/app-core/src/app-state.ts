// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)

import type { FigureEditingValue, FigureWidthError } from './figure-editing'
import type { FigureTarget, MathTarget, RawTypstTarget } from '@tepst/editor-core'
import type {
  AppSettings,
  Diagnostic,
  DocumentSettings,
  ErrorCode,
  MathMode,
  MathSyntax,
  RecentFile,
} from '@tepst/platform'

/**
 * PDF 出力の進み具合。
 * ユーザーがキャンセルしたときは失敗ではないので `idle` に戻す。
 * 失敗の文言は `errorCode` を `error.<エラーコード>` の i18n キーにして画面が引く（10 §4）。
 */
export type PdfExportState =
  | { readonly status: 'idle' }
  | { readonly status: 'running' }
  | { readonly status: 'succeeded'; readonly fileName: string }
  | { readonly status: 'failed'; readonly errorCode: ErrorCode }

/** 文書ファイルの操作結果。通知は画面に表示している間も編集を妨げない。 */
export type FileOperationState =
  | { readonly status: 'idle' | 'running' }
  | { readonly status: 'failed'; readonly errorCode: ErrorCode; readonly operation: 'open' | 'save' | 'saveAs' }
  | { readonly status: 'saved'; readonly fileName: string }
/** `devAction` は開発版だけの項目の処理（04 §5.5） */
type NotificationOperation =
  'open' | 'save' | 'saveAs' | 'exportPdf' | 'saveSettings' | 'insertImage' | 'removeUnusedImages' | 'devAction'

/** 操作に応じた通知。画面が重大度と種類から表示文言を引く（04 §5）。 */
export type AppNotification = { readonly id: number } & (
  | { readonly severity: 'info'; readonly kind: 'pdfSaved'; readonly fileName: string }
  | { readonly severity: 'info'; readonly kind: 'appUpdateAvailable'; readonly version: string }
  /** OS のサンドボックスを無効にして起動した（`PlatformApi.isSandboxDisabled`。02 §8 の 7 の例外）。起動時に 1 回だけ出す */
  | { readonly severity: 'warning'; readonly kind: 'sandboxDisabled' }
  | { readonly severity: 'warning'; readonly kind: 'externalTool' }
  | { readonly severity: 'warning'; readonly kind: 'tableRepairTooLarge' }
  | { readonly severity: 'warning'; readonly kind: 'tableInCell' }
  /** 使っていない画像の削除（#503）。印を付けた。次の保存から書かない */
  | { readonly severity: 'info'; readonly kind: 'unusedImagesRemoved'; readonly count: number }
  /** 使っていない画像は無い */
  | { readonly severity: 'info'; readonly kind: 'noUnusedImages' }
  /** 組版に失敗したか、文書に誤りがあるので、使っている画像を確かめられず、削除しなかった */
  | { readonly severity: 'warning'; readonly kind: 'unusedImagesNotChecked' }
  /** 確かめる間・確認の間に文書が替わったので、削除しなかった。やり直させる */
  | { readonly severity: 'warning'; readonly kind: 'unusedImagesChanged' }
  /** 保存の前に組版で確かめられなかったので、削除の印を全部外して保存した */
  | { readonly severity: 'warning'; readonly kind: 'unusedImagesKept' }
  /**
   * 同じ名前で PDF に出力しようとしたら、同じ名前の PDF が別の文書のものだったが、ほかのダイアログや編集部品が開いていて
   * 確認を出せなかったので、書かなかった（#556）。`fileName` は PDF のファイル名
   */
  | { readonly severity: 'warning'; readonly kind: 'sameNamePdfNotWritten'; readonly fileName: string }
  /** 開発版だけの未実装の項目を選んだとき（04 §5.5）。`label` は項目の表示名で、翻訳しない */
  | { readonly severity: 'warning'; readonly kind: 'notImplemented'; readonly label: string }
  /** 開発版だけの項目が出す通知（トーストの見本など。#322）。`text` は開発者向けで翻訳しない */
  | { readonly severity: 'info' | 'warning' | 'error'; readonly kind: 'devMessage'; readonly text: string }
  | {
      readonly severity: 'error'
      readonly kind: 'operationFailed'
      readonly operation: NotificationOperation
      readonly errorCode: ErrorCode
    }
)

/**
 * 編集中の文書の状態。正本の文書そのものは editor-core の DocStore が持ち、画面に要るものだけをここに写す。
 * 文書が変わったときの通知は debounce（150ms）され、IME の変換中は止まる（04 §6）。
 */
export interface DocumentState {
  /** 今の文書のファイル名。まだ保存していなければ `null` */
  readonly fileName: string | null
  /** 最後に開いた・保存した文書から変わっているか（タイトルの未保存の印。04 §5） */
  readonly isDirty: boolean
  readonly canUndo: boolean
  readonly canRedo: boolean
}

/**
 * エディタの表示の状態。編集の Action が実行できるか（`describe(id).canRun`）は、選択範囲と内容で変わる。
 * DocStore への通知は debounce されるので、それとは別に、エディタの transaction のたびにここを替える（04 §5）
 */
export interface EditorViewState {
  readonly showEditingMarks: boolean
  /**
   * エディタを取り付け・取り外したときと、エディタの内容か選択範囲が変わったときに 1 増える。
   * 画面はこの値が替わったら Action の `canRun` と `pressed` を取り直す。値そのものに意味は無い
   */
  readonly revision: number
}

/** 画面の上に開くダイアログ。同時に開くのは 1 つだけ */
export type DialogId =
  | 'link'
  | 'discard'
  | 'documentSettings'
  | 'documentSettingsMismatch'
  | 'settings'
  | 'about'
  | 'removeUnusedImages'
  | 'sameNamePdfConflict'

/** 同じ名前で PDF に出力するときの確認（#556）に出す、同じ名前の PDF のファイル名（フォルダを含まない） */
export interface SameNamePdfConflict {
  readonly fileName: string
}

/** 使っていない画像の削除の確認（#503）に出す、対象の枚数と合計のバイト数 */
export interface UnusedImagesSummary {
  readonly count: number
  readonly totalBytes: number
}

/** アプリ全体の状態（ADR-0002・ADR-0007）。UI はこれを読むだけで、書き換えは `AppApi.run` で依頼する */
/** 最後の組版結果。未取得は null。失敗時もページ数を保つ（04 §5） */
export interface TypesettingState {
  readonly pageCount: number | null
  readonly diagnostics: readonly Diagnostic[] | null
  readonly elapsedMs: number | null
  readonly isStale: boolean
  readonly isRunning: boolean
  readonly errorCode: ErrorCode | null
}

/** 差分を適用した後の、画面に表示できるページ。 */
export interface PreviewPage {
  readonly index: number
  readonly hash: string
  readonly svg: string
}

/**
 * 編集中の数式の組版結果（04 §4.4）。
 * - `none`: 結果が無い（式が空）
 * - `pending`: IME の変換中・組版中。直前の結果が無いか、入力が止まっても結果が無い
 * - `rendered`: 組版した SVG と大きさ（pt。03 §3.6）。入力が止まるまでは、直前の値の結果のことがある（`failed` も同じ）
 * - `failed`: 式の誤り（`diagnostics`）か、エンジンの失敗（`errorCode`。文言は `error.<エラーコード>`）
 */
export type MathPreviewState =
  | { readonly status: 'none' | 'pending' }
  | {
      readonly status: 'rendered'
      readonly svg: string
      readonly widthPt: number
      readonly heightPt: number
      readonly baselinePt: number
    }
  | { readonly status: 'failed'; readonly diagnostics: readonly Diagnostic[]; readonly errorCode: ErrorCode | null }

/** 数式の値。`syntax` は `app-core` が型ガード（`isMathSyntax`）で確かめた値 */
export interface MathEditingValue {
  readonly src: string
  readonly syntax: MathSyntax
}

/**
 * 編集中の数式（04 §4.4）。開くのは本文の式のクリック・選択して Enter（editor-core の `onMathOpen`）と、式の挿入の Action。
 * 閉じるのは `math.commit`・`math.cancel` と、対象の式が無くなったとき（Undo・Redo・開く・新規・式の削除）
 */
export interface MathEditingState {
  /** 式の対象。editor-core の不透明な値で、画面は中身を見ない（別の式を開いたかの見分けにだけ使える） */
  readonly target: MathTarget
  readonly mode: MathMode
  /** 開いたときの値 */
  readonly initial: MathEditingValue
  /** 今の値（`math.edit` で替わる）。確定するまで文書には入れない */
  readonly value: MathEditingValue
  /** ユーザーが編集したか。値の比較ではなく `math.edit` の有無で決める（06 §2.1） */
  readonly isEdited: boolean
  /** 編集部品が IME の変換中か（最後の `math.edit` の値） */
  readonly isComposing: boolean
  /**
   * `math.commit` が、句読点を移すかの検査（`EngineApi.checkMath`）の結果を待っているか（04 §4.4）。
   * 待つ間は入力（`math.edit`）・ほかの確定・取消を受け付けない。画面は入力欄を開いたまま保つ
   */
  readonly isCommitting: boolean
  readonly preview: MathPreviewState
}

/**
 * 編集中の RawTypst ブロック（04 §4.1）。開くのはブロックのクリック・選択して Enter（editor-core の `onRawTypstOpen`）、
 * メニュー・コマンドパレット・コンテキストメニューの `rawTypst.openEditor`、挿入の `insert.rawTypst`。
 * 閉じるのは `rawTypst.commit`・`rawTypst.cancel` と、対象のブロックが無くなったとき
 */
export interface RawTypstEditingState {
  /** RawTypst ブロックの対象。editor-core の不透明な値で、画面は中身を見ない */
  readonly target: RawTypstTarget
  /** 開いたときのソース。無変更で閉じたときに文書と Undo 履歴を変えないために保持する */
  readonly initialSrc: string
  /** 今のソース（`rawTypst.edit` で替わる）。確定するまで文書には入れない */
  readonly src: string
  /** ユーザーが編集したか */
  readonly isEdited: boolean
  /** 編集部品が IME の変換中か（最後の `rawTypst.edit` の値） */
  readonly isComposing: boolean
  /** 診断から開くたびに作る操作。範囲が無ければ入力欄にフォーカスする */
  readonly diagnosticSelection?: { readonly range: Diagnostic['range'] } | undefined
}

/**
 * 編集中の図（04 §4.3.1。#494）。開くのは図の画像のクリック・図を選んで Enter（editor-core の `onFigureOpen`）、
 * メニュー・コマンドパレット・コンテキストメニューの `figure.openEditor`。
 * 閉じるのは `figure.commit`・`figure.cancel`・`figure.addCaption` と、対象の図が無くなったとき
 */
export interface FigureEditingState {
  /** 図の対象。editor-core の不透明な値で、画面は中身を見ない */
  readonly target: FigureTarget
  /** 開いたときの `width`（そのまま）。`kept` を選べるかと、その表示に使う */
  readonly initialWidth: string | null
  /** 開いたときの値。無変更で閉じたときに文書と Undo 履歴を変えないために保持する */
  readonly initial: FigureEditingValue
  /** 今の値（`figure.edit` で替わる）。確定するまで文書には入れない */
  readonly value: FigureEditingValue
  /** ユーザーが編集したか */
  readonly isEdited: boolean
  /** % の入力欄が IME の変換中か（最後の `figure.edit` の値） */
  readonly isComposing: boolean
  /** 今の値の幅の誤り。誤りがあると確定できない（文言は `figureEditor.widthError.<誤り>`） */
  readonly widthError: FigureWidthError | null
}

export interface AppState {
  readonly typesetting: TypesettingState
  readonly previewPages: readonly PreviewPage[]
  /** PDF に出力したスナップショットの診断。裏の組版の診断とは独立 */
  readonly pdfDiagnostics: readonly Diagnostic[] | null
  readonly document: DocumentState
  /** 今の文書の設定（F-02・F-12。正本は DocStore の `document.settings`） */
  readonly documentSettings: DocumentSettings
  readonly pdfExport: PdfExportState
  readonly fileOperation: FileOperationState
  readonly notifications: readonly AppNotification[]
  readonly editor: EditorViewState
  /** アプリ設定（起動時に PlatformApi.getSettings から読み込む） */
  readonly settings: AppSettings
  /** 保存済み設定の読み込みが終わり、文書の既定値を設定画面から編集できるか */
  readonly isSettingsReady: boolean
  /** 最近使ったファイルの一覧（新しい順） */
  readonly recentFiles: readonly RecentFile[]
  /** 開いた文書の設定が既定と違う項目のパス（`documentSettingsMismatch` を開いている間だけ入る。ADR-0011） */
  readonly documentSettingsMismatch: readonly string[]
  /** コマンドパレットの表示。別のダイアログとは同時に開かない */
  readonly commandPaletteOpen: boolean
  /** 開いているダイアログ。無ければ `null` */
  readonly dialog: DialogId | null
  /** 使っていない画像の削除の対象（`removeUnusedImages` を開いている間だけ入る。#503） */
  readonly unusedImages: UnusedImagesSummary | null
  /** 同じ名前の PDF が別の文書のものだったときの確認（`sameNamePdfConflict` を開いている間だけ入る。#556） */
  readonly sameNamePdfConflict: SameNamePdfConflict | null
  /**
   * 編集中の数式。無ければ `null`。ダイアログ・コマンドパレットとは同時に開かない（開いている間は、それらを開く Action の `canRun` が `false`）。
   * 新しい式の既定の `syntax` は `settings.defaultMathSyntax`
   */
  readonly mathEditing: MathEditingState | null
  /**
   * 編集中の RawTypst ブロック。無ければ `null`。ダイアログ・コマンドパレット・数式編集とは同時に開かない
   */
  readonly rawTypstEditing: RawTypstEditingState | null
  /**
   * 編集中の図。無ければ `null`。ダイアログ・コマンドパレット・数式・RawTypst の編集とは同時に開かない
   */
  readonly figureEditing: FigureEditingState | null
}
