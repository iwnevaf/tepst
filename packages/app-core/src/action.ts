// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)

import type { AppSettings, Diagnostic, DocumentSettings } from '@tepst/platform'

type PreferencesPatch = Partial<
  Pick<
    AppSettings,
    'locale' | 'theme' | 'defaultMathSyntax' | 'viewMode' | 'defaultDocumentSettings' | 'documentSettingsDialogItems'
  >
>

/** Action の ID ごとの引数（10 §4 の `<分類>.<操作>`）。Action を足すときはここに 1 行足す */
export interface ActionArgsById {
  'file.new': []
  'file.open': []
  'file.openRecent': [id: string]
  'file.save': []
  'file.saveAs': []
  'file.close': []
  'file.confirmDiscard': []
  /** 使っていない画像を探し、確認のダイアログを出す（#503） */
  'file.removeUnusedImages': []
  /** 確認のダイアログで、使っていない画像に「保存で書かない」の印を付ける */
  'file.confirmRemoveUnusedImages': []
  'notification.dismiss': [id: number]
  'file.exportPdf': []
  /**
   * 開いている `.tepst` と同じフォルダに、拡張子を `.pdf` に替えた名前で出力する（F-25。#556）。
   * まだ保存していない文書は `file.exportPdf` と同じくダイアログで名前を決める
   */
  'file.exportSameNamePdf': []
  /** 同じ名前の PDF が別の文書のものだったときの確認で、上書きする */
  'file.overwriteSameNamePdf': []
  /** 同じ名前の PDF が別の文書のものだったときの確認で、ダイアログで別の名前を決めて出力する */
  'file.exportConflictingPdfAs': []
  'edit.undo': []
  'edit.redo': []
  'edit.toggleBold': []
  'edit.toggleItalic': []
  'edit.toggleUnderline': []
  'edit.toggleStrike': []
  'edit.toggleCode': []
  'edit.toggleBulletList': []
  'edit.toggleOrderedList': []
  'edit.toggleBlockquote': []
  'edit.toggleTitle': []
  'edit.toggleHeading1': []
  'edit.toggleHeading2': []
  'edit.toggleHeading3': []
  'edit.setParagraph': []
  'edit.toggleCodeBlock': []
  'edit.setHardBreak': []
  'edit.setLink': [url: string]
  'edit.unsetLink': []
  'edit.insertHorizontalRule': []
  'edit.insertPageBreak': []
  'edit.openLinkDialog': []
  'edit.alignLeft': []
  'edit.alignCenter': []
  'edit.alignRight': []
  'edit.alignJustify': []
  'edit.alignDefault': []
  'format.openDocumentSettings': []
  'format.updateDocumentSettings': [settings: DocumentSettings]
  /** 開いた文書の設定を、アプリの既定の文書の設定に合わせる（ダイアログの「アプリの設定に合わせる」） */
  'format.applyAppDocumentSettings': []
  'insert.inlineMath': []
  'insert.displayMath': []
  'insert.rawTypst': []
  /** ダイアログで画像を選び、図として入れる（04 §5.1）。キャンセルでは何も変えない */
  'insert.image': []
  /** 表を入れる。大きさを省略すると 3 行 3 列。行か列が 1 未満か整数でなければ何もしない（04 §4.7.6） */
  'insert.table': [size?: { readonly rows: number; readonly columns: number }]
  'table.delete': []
  'table.addRowBefore': []
  'table.addRowAfter': []
  'table.addColumnBefore': []
  'table.addColumnAfter': []
  'table.deleteRow': []
  'table.deleteColumn': []
  'table.mergeCells': []
  'table.splitCell': []
  'table.toggleHeaderRow': []
  'table.toggleHeaderColumn': []
  'edit.toggleMathDisplay': []
  /** 編集部品の入力（06 §2.1 の `edit`）。`syntax` は部品が受け取った文字列のまま渡し、app-core が確かめる */
  'math.edit': [value: { readonly src: string; readonly syntax: string }, isComposing: boolean]
  /** 選んでいる式の編集部品を開く（メニューの「数式を編集…」。式を選んで Enter と同じ） */
  'math.openEditor': []
  /** 本文にフォーカスして確定するときは、その時点の選択を保つ */
  'math.commit': [source?: 'editor-focus']
  'math.cancel': []
  /** RawTypst 編集欄の入力 */
  'rawTypst.edit': [src: string, isComposing: boolean]
  /** 選んでいる RawTypst ブロックの編集欄を開く */
  'rawTypst.openEditor': []
  /** 裏の組版診断が指す RawTypst を開く */
  'rawTypst.openDiagnostic': [diagnostic: Diagnostic]
  'rawTypst.commit': []
  'rawTypst.cancel': []
  /** 選んでいる図（図そのものか、キャプションの中の選択）の編集パネルを開く（#494） */
  'figure.openEditor': []
  /**
   * 編集パネルの入力。値は部品が受け取った文字列のまま渡し、app-core が確かめる（知らない値は受け付けない）。
   * `isComposing` は % の入力欄が IME の変換中か
   */
  'figure.edit': [
    patch: { readonly widthMode?: string; readonly percent?: string; readonly align?: string },
    isComposing: boolean,
  ]
  'figure.commit': []
  'figure.cancel': []
  /** 図にキャプションを足して、カーソルを中に置く。編集パネルを開いていれば確定して閉じる。既にあれば実行できない */
  'figure.addCaption': []
  'view.togglePreview': []
  'view.toggleEditingMarks': []
  'view.zoomIn': []
  'view.zoomOut': []
  'view.zoomReset': []
  'view.openSettings': []
  'view.updatePreferences': [patch: PreferencesPatch]
  'view.setSplitRatio': [ratio: number]
  'view.openCommandPalette': []
  'view.closeCommandPalette': []
  'view.closeDialog': []
  'view.setWindowTitle': [title: string]
  'help.about': []
}

export type ActionId = keyof ActionArgsById

export type ActionArgs<K extends ActionId> = ActionArgsById[K]

/** 実行時に一覧が要る場面（i18n のキーの検査、将来のコマンドパレット）のための ID の一覧 */
export const ACTION_IDS = [
  'file.new',
  'file.open',
  'file.openRecent',
  'file.save',
  'file.saveAs',
  'file.close',
  'file.confirmDiscard',
  'file.removeUnusedImages',
  'file.confirmRemoveUnusedImages',
  'notification.dismiss',
  'file.exportPdf',
  'file.exportSameNamePdf',
  'file.overwriteSameNamePdf',
  'file.exportConflictingPdfAs',
  'edit.undo',
  'edit.redo',
  'edit.toggleBold',
  'edit.toggleItalic',
  'edit.toggleUnderline',
  'edit.toggleStrike',
  'edit.toggleCode',
  'edit.toggleBulletList',
  'edit.toggleOrderedList',
  'edit.toggleBlockquote',
  'edit.toggleTitle',
  'edit.toggleHeading1',
  'edit.toggleHeading2',
  'edit.toggleHeading3',
  'edit.setParagraph',
  'edit.toggleCodeBlock',
  'edit.setHardBreak',
  'edit.setLink',
  'edit.unsetLink',
  'edit.insertHorizontalRule',
  'edit.insertPageBreak',
  'edit.openLinkDialog',
  'edit.alignLeft',
  'edit.alignCenter',
  'edit.alignRight',
  'edit.alignJustify',
  'edit.alignDefault',
  'format.openDocumentSettings',
  'format.updateDocumentSettings',
  'format.applyAppDocumentSettings',
  'insert.inlineMath',
  'insert.displayMath',
  'insert.rawTypst',
  'insert.image',
  'insert.table',
  'table.delete',
  'table.addRowBefore',
  'table.addRowAfter',
  'table.addColumnBefore',
  'table.addColumnAfter',
  'table.deleteRow',
  'table.deleteColumn',
  'table.mergeCells',
  'table.splitCell',
  'table.toggleHeaderRow',
  'table.toggleHeaderColumn',
  'edit.toggleMathDisplay',
  'math.edit',
  'math.openEditor',
  'math.commit',
  'math.cancel',
  'rawTypst.edit',
  'rawTypst.openEditor',
  'rawTypst.openDiagnostic',
  'rawTypst.commit',
  'rawTypst.cancel',
  'figure.openEditor',
  'figure.edit',
  'figure.commit',
  'figure.cancel',
  'figure.addCaption',
  'view.togglePreview',
  'view.toggleEditingMarks',
  'view.zoomIn',
  'view.zoomOut',
  'view.zoomReset',
  'view.openSettings',
  'view.updatePreferences',
  'view.setSplitRatio',
  'view.openCommandPalette',
  'view.closeCommandPalette',
  'view.closeDialog',
  'view.setWindowTitle',
  'help.about',
] as const satisfies readonly ActionId[]

/** Action の表示に要る情報（ADR-0007） */
export interface ActionInfo {
  /** 表示名の i18n キー（10 §4） */
  readonly labelKey: string
  /**
   * ショートカットの割り当て。割り当てが無ければ `undefined`。正本は `shortcuts.ts` で管理し、
   * ProseMirror のキー名の書式で修飾キーは `Mod`・`Alt`・`Shift` の順に並べ、文字のキーは小文字で書く（例: `Mod-Shift-z`。04 §1.1）。
   * キーの処理は画面全体のリスナー（文字入力に近い `Shift-Enter` のみエディタ）が受け持つ
   */
  readonly shortcut: string | undefined
  /** Action を実行できない場所や状態でも、画面がブラウザの既定動作を抑止するか */
  readonly shouldSuppressShortcutDefault?: true
  /** いま実行できるか */
  readonly canRun: boolean
  /** トグルなら現在の選択・入力位置で有効か */
  readonly pressed?: boolean
}

/** 入力を別途必要とする Action とダイアログ・数式の編集部品の内部の操作は一覧に出さない。リンクは入力画面を開く。 */
export const PALETTE_ACTION_IDS = ACTION_IDS.filter(
  (
    id,
  ): id is Exclude<
    ActionId,
    | 'edit.setLink'
    | 'format.updateDocumentSettings'
    | 'format.applyAppDocumentSettings'
    | 'file.openRecent'
    | 'view.setWindowTitle'
    | 'view.setSplitRatio'
    | 'view.updatePreferences'
    | 'file.confirmDiscard'
    | 'file.confirmRemoveUnusedImages'
    | 'file.overwriteSameNamePdf'
    | 'file.exportConflictingPdfAs'
    | 'notification.dismiss'
    | 'view.closeDialog'
    | 'view.openCommandPalette'
    | 'view.closeCommandPalette'
    | 'math.edit'
    | 'math.commit'
    | 'math.cancel'
    | 'rawTypst.edit'
    | 'rawTypst.openDiagnostic'
    | 'rawTypst.commit'
    | 'rawTypst.cancel'
    | 'figure.edit'
    | 'figure.commit'
    | 'figure.cancel'
  > =>
    ![
      'edit.setLink',
      'format.updateDocumentSettings',
      'format.applyAppDocumentSettings',
      'file.openRecent',
      'view.setWindowTitle',
      'view.setSplitRatio',
      'view.updatePreferences',
      'file.confirmDiscard',
      'file.confirmRemoveUnusedImages',
      'file.overwriteSameNamePdf',
      'file.exportConflictingPdfAs',
      'notification.dismiss',
      'view.closeDialog',
      'view.openCommandPalette',
      'view.closeCommandPalette',
      'math.edit',
      'math.commit',
      'math.cancel',
      'rawTypst.edit',
      'rawTypst.openDiagnostic',
      'rawTypst.commit',
      'rawTypst.cancel',
      'figure.edit',
      'figure.commit',
      'figure.cancel',
    ].includes(id),
)
