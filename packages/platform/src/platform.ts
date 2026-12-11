// 初版: Antigravity / Gemini 4 / 2026-10-30 (#23)

import { DEFAULT_DOCUMENT_SETTINGS } from './default-document'

import type { DocumentSettings } from './generated/DocumentSettings'
import type { OpenedDocument } from './generated/OpenedDocument'
import type { TepstDocument } from './generated/TepstDocument'

/** 実行環境の種別。 */
export type PlatformKind = 'tauri' | 'electron' | 'web'

/** 購読・イベント登録の解除関数。 */
export type Unsubscribe = () => void

/** アプリの表示言語（`docs/01_requirements.md` §4・`docs/04_frontend.md` §7）。 */
export type AppLocale = 'ja' | 'en'

/** アプリのテーマ（`docs/01_requirements.md` §4・`docs/04_frontend.md` §7）。 */
export type AppTheme = 'light' | 'dark'

/** 数式の既定の入力記法（#135）。 */
export type DefaultMathSyntax = 'typst' | 'latex'

/** プレビューの表示モード（`docs/04_frontend.md` §5）。Phase 1 はエディタのみ（既定）と並べて表示の 2 つ。 */
export type ViewMode = 'editor' | 'split'

/** エディタの既定のズーム倍率（%）。 */
export const DEFAULT_EDITOR_ZOOM = 100
/** エディタの最小ズーム倍率（%）。 */
export const MIN_EDITOR_ZOOM = 50
/** エディタの最大ズーム倍率（%）。 */
export const MAX_EDITOR_ZOOM = 200
/** エディタのズーム倍率の刻み幅（%）。 */
export const EDITOR_ZOOM_STEP = 10

/** エディタのズーム倍率を 50〜200 の整数に丸めて収める。有限の数値でなければ既定値 100 にする。 */
export const normalizeEditorZoom = (zoom: unknown): number =>
  typeof zoom === 'number' && Number.isFinite(zoom)
    ? Math.min(MAX_EDITOR_ZOOM, Math.max(MIN_EDITOR_ZOOM, Math.round(zoom)))
    : DEFAULT_EDITOR_ZOOM

/** アプリ設定（`docs/04_frontend.md` §2・§5・§7、#135）。 */
export interface AppSettings {
  readonly locale: AppLocale
  readonly theme: AppTheme
  readonly defaultMathSyntax: DefaultMathSyntax
  readonly viewMode: ViewMode
  /** 並べて表示の分割比率（0.2〜0.8、既定 0.5） */
  readonly splitRatio: number
  /** エディタのズーム倍率（50〜200%、既定 100%） */
  readonly editorZoom: number
  /** 既定の文書の設定。新しい文書はこれから作る（ADR-0011） */
  readonly defaultDocumentSettings: DocumentSettings
  /**
   * 開いた文書の設定が既定と違うとき、ダイアログを出す項目（`settings` の中のパス。例: `math.trailingPunctuation`）。
   * 知らないパスは画面が無視する
   */
  readonly documentSettingsDialogItems: readonly string[]
}

/** 既定で文書と違うときにダイアログを出す項目（ADR-0011） */
export const DEFAULT_DOCUMENT_SETTINGS_DIALOG_ITEMS: readonly string[] = ['math.trailingPunctuation']

/** アプリ設定の既定値。 */
export const DEFAULT_APP_SETTINGS: AppSettings = {
  locale: 'ja',
  theme: 'light',
  defaultMathSyntax: 'typst',
  viewMode: 'editor',
  splitRatio: 0.5,
  editorZoom: DEFAULT_EDITOR_ZOOM,
  defaultDocumentSettings: DEFAULT_DOCUMENT_SETTINGS,
  documentSettingsDialogItems: DEFAULT_DOCUMENT_SETTINGS_DIALOG_ITEMS,
}

/**
 * 最近使ったファイル（`docs/04_frontend.md` §2）。
 * `id` は不透明な識別子で、パスを含まない。`openRecentFile` に渡して開く。
 */
export interface RecentFile {
  readonly id: string
  readonly name: string
  /** 最後に開いた・保存した時刻（RFC 3339 の UTC） */
  readonly openedAt: string
}

/** OS メニューに渡す、翻訳済みのメニュー。項目の並びは配列の順に従う。 */
export interface NativeMenu {
  readonly label: string
  readonly items: readonly NativeMenuEntry[]
}

export type NativeMenuEntry =
  | {
      readonly type: 'item'
      /** 選択通知で返す ID。表示名や表示位置が変わっても変わらない。 */
      readonly id: string
      readonly label: string
      readonly disabled?: boolean
      /** チェック付きの項目にだけ指定する。 */
      readonly checked?: boolean
      /** AppApi のキー名。表示用であり、OS のアクセラレーターを登録する指定ではない。 */
      readonly shortcut?: string
    }
  | { readonly type: 'separator' }
  | (NativeMenu & { readonly type: 'submenu'; readonly disabled?: boolean })

/**
 * ファイル保存ダイアログの拡張子フィルタ。
 */
export interface FileFilter {
  readonly name: string
  readonly extensions: readonly string[]
}

/**
 * 保存先ファイルの識別子（`docs/04_frontend.md` §2、`docs/02_architecture.md` §7.2）。
 * パスは実行環境によって表現が違うため、中身を見ない値として扱う。
 * `openDocument`・`saveDocument` が返す `id` は、ネイティブ側が発行した不透明なトークンで、パスを含まない。
 */
export interface FileHandle {
  readonly id: string
  readonly name: string
}

/**
 * 文書のアセット（画像など）の置き場の識別子。ネイティブ側が発行した不透明なトークンで、パスを含まない。
 * ファイル（`FileHandle`）ではなく文書に結び付き、保存していない文書も、名前を付けて保存の前と後も同じものを使う。
 */
export interface AssetStoreHandle {
  readonly id: string
}

/** 置き場に取り込んだ画像 */
export interface PickedAsset {
  /** 文書の図が指す `assets/<ファイル名>` */
  readonly id: string
}

/**
 * 置き場の、開いたときからあるアセット（#503）。取り込んだ画像は、図が参照しなければもともと保存で書かないので含めない
 */
export interface StoredAsset {
  /** `assets/…` の名前（図の `asset` と同じ形。サブディレクトリの中のものは `/` を含む）。画像とは限らない */
  readonly id: string
  /** バイト数 */
  readonly size: number
  /** 「保存で書かない」の印があるか */
  readonly excluded: boolean
}

/**
 * 置き場から読んだ画像のメディアタイプ（中身で判定した形式。#486 の 5）。
 * 順序は Rust の `IMAGE_MEDIA_TYPES` と同じ（Tauri は応答の末尾の 1 バイトで、この添字を渡す）
 */
export const ASSET_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'] as const

export type AssetImageType = (typeof ASSET_IMAGE_TYPES)[number]

export const isAssetImageType = (value: unknown): value is AssetImageType =>
  typeof value === 'string' && (ASSET_IMAGE_TYPES as readonly string[]).includes(value)

/** エディタが要求できる長辺の範囲（03 §6.7）。tepst-render の上限とそろえる */
export const isAssetImageMaxEdge = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2048

/** エディタに表示するために、置き場から読んだ画像（#490） */
export interface AssetImage {
  readonly data: Uint8Array<ArrayBuffer>
  /** 中身で判定した形式。拡張子は見ない */
  readonly type: AssetImageType
}

/**
 * 実行環境で使える機能（`docs/04_frontend.md` §2）。
 * 使えない機能の操作は、画面で実行できないようにする（呼ぶと `INTERNAL` で失敗する）。
 */
export interface PlatformCapabilities {
  /** `openDocument`・`saveDocument` を使えるか。Web は Phase 2 まで false */
  readonly documentFiles: boolean
  /**
   * 画像の置き場（`createAssetStore`・`pickImage`・`importImage`・`readAsset`・`listAssets`・`setAssetsExcluded`）を使えるか。
   * Web は Phase 2 まで false
   */
  readonly images: boolean
  /** 開いたファイルに上書き保存できるか。Web は FS Access API が使えるときだけ true にする（Phase 2） */
  readonly overwriteSave: boolean
  /** `saveSameNamePdf`（同じ名前で PDF を出力。#555）を使えるか。Web は Phase 1 では false（扱いは Phase 2 で決める） */
  readonly sameNamePdf: boolean
  /** システムフォントを使えるか。フォント管理（F-24）の実装までは全環境 false */
  readonly systemFonts: boolean
  /** Git 連携（Phase 5）。今は全環境 false */
  readonly git: boolean
  /** プラグイン（Phase 4）。今は全環境 false */
  readonly plugins: boolean
}

/**
 * 保存する内容（`docs/04_frontend.md` §2）。
 * アセットの実体は Platform 側（デスクトップはネイティブの作業ディレクトリ）が置き場に持ち、保存のときに選んで書く。
 */
export interface DocumentFile {
  readonly document: TepstDocument
  /** 文書の置き場。新規の文書は `createAssetStore` で作ったもの、開いた文書は `OpenedFile.assets` */
  readonly assets: AssetStoreHandle
}

/**
 * `saveSameNamePdf` の結果（#555）。`name` は PDF のファイル名で、フォルダを含まない。
 * `conflict` は、同じ名前の PDF があり、この文書から出力したものと確かめられなかったので書かなかったことを表す
 */
export type SameNamePdfResult =
  { readonly status: 'written'; readonly name: string } | { readonly status: 'conflict'; readonly name: string }

/** 開いたファイル。文書と外部ツールの検知の結果（`docs/05_document_model.md` §4.3・§4.4）に、ファイルと置き場の識別子を足したもの */
export interface OpenedFile extends OpenedDocument {
  /** 上書き保存の `target` に渡す */
  readonly handle: FileHandle
  /** 開いた文書の置き場。ファイルのアセットが入っている */
  readonly assets: AssetStoreHandle
}

/**
 * 実行環境の差を隠すインターフェース（`docs/04_frontend.md` §2）。
 */
export interface PlatformApi {
  readonly kind: PlatformKind
  readonly capabilities: PlatformCapabilities

  /** デスクトップ版だけが提供する更新確認。現在より新しい公開版があればその版を返す。 */
  readonly checkForAppUpdate?: (currentVersion: string, signal: AbortSignal) => Promise<string | null>

  /**
   * OS のサンドボックスを無効にして起動したか。Electron 版だけが提供する（`docs/02_architecture.md` §8 の 7 の例外。
   * `docs/07_build_and_release.md` §4.1）。`true` なら画面が警告を出す
   */
  readonly isSandboxDisabled?: () => Promise<boolean>

  /** OS メニューを実装したシェルだけが提供する。 */
  readonly nativeMenu?: {
    /** 全体のスナップショットを受け取る。非同期の反映は実装側で順序と失敗を扱う。 */
    setMenus(menus: readonly NativeMenu[]): void
    /** ユーザーが項目を選んだときに、その ID を一度だけ通知する。 */
    subscribe(listener: (id: string) => void): Unsubscribe
  }

  /**
   * ダイアログで `.tepst` を選んで開く。`id` の検査・修復と外部ツールの検知の結果も返す。
   * キャンセルされた場合は `null` を返す（`docs/10_conventions.md` §3.3）。
   */
  openDocument(): Promise<OpenedFile | null>

  /** OS の関連付けから渡された文書。通知にはパスを含めず、キューから 1 件ずつ開く。 */
  readonly associatedFiles?: {
    openNext(): Promise<OpenedFile | null>
    /** 登録時に一度、以降は開く要求が届いたときに通知する。 */
    subscribe(listener: () => void): Unsubscribe
  }

  /**
   * 文書を `.tepst` に保存する。`meta.updatedAt` は Platform 側が保存の時刻にする。
   * `target` があれば、そのファイルに上書きする（ダイアログを出さず、`null` を返さない）。
   * `target` に渡せるのは、`openDocument`・`associatedFiles.openNext`・`openRecentFile`・`saveDocument` が返した `FileHandle` だけである。
   * `target` が無ければダイアログで保存先を選び、キャンセルされた場合は `null` を返す。
   * `file.assets` は、`target` のファイルを開いた・保存した文書の置き場でなければならない（違えば `INTERNAL`）。
   */
  saveDocument(file: DocumentFile, target?: FileHandle): Promise<FileHandle | null>

  /** 新しい文書の、空の置き場を作る */
  createAssetStore(): Promise<AssetStoreHandle>

  /**
   * ダイアログで画像を選び、置き場に取り込む。キャンセルされた場合は `null` を返す。
   * 対応していない形式・上限の超過は `INVALID_DOCUMENT`、読み書きの失敗は `IO`、覚えのない置き場は `INTERNAL` で失敗する。
   */
  pickImage(store: AssetStoreHandle): Promise<PickedAsset | null>

  /** 貼り付け・ドロップされた画像のバイト列を置き場に取り込む。失敗は `pickImage` と同じ */
  importImage(store: AssetStoreHandle, data: Uint8Array<ArrayBuffer>): Promise<PickedAsset>

  /**
   * 置き場の画像を、エディタに表示するために読む（#490）。`id` は図が指す `assets/<ファイル名>`。パスは渡さない・返さない。
   * 長辺を指定すると、エディタ用の縮小画像を返す（縮小できない場合は元画像）。省略時は元画像を返す。
   * 長辺が範囲外なら `INTERNAL`。覚えのない置き場（ファイルの `FileHandle.id` を含む）と終了の後は `INTERNAL`、置き場に無い・不正な `id` は
   * `ASSET_NOT_FOUND`、表示できる形式でないものは `INVALID_DOCUMENT`、読み込みの失敗は `IO` で失敗する
   */
  readAsset(store: AssetStoreHandle, id: string, maxEdge?: number): Promise<AssetImage>

  /**
   * 置き場の、開いたときからあり今もあるアセットを、名前順に返す（#503）。
   * 覚えのない置き場と終了の後は `INTERNAL`、置き場を読めないときは `IO` で失敗する
   */
  listAssets(store: AssetStoreHandle): Promise<StoredAsset[]>

  /**
   * 置き場のアセットに「保存で書かない」の印を付ける（`isExcluded` が `true`）・外す（#503）。次の保存から効き、置き場の実体は消さない。
   * 図が参照するアセットは、印があっても書く。印を付けられるのは開いたときからのアセットだけで、ほかの ID・`assets/` で始まらない ID・
   * 覚えのない置き場は `INTERNAL` で失敗し、どの印も変えない。外すときは、印の無い ID を無視する
   */
  setAssetsExcluded(store: AssetStoreHandle, ids: readonly string[], isExcluded: boolean): Promise<void>

  /**
   * バイナリデータ（PDF など）をファイルとして保存する。
   * ユーザーが保存をキャンセルした場合は `null` を返す（`docs/10_conventions.md` §3.3）。
   */
  saveBinary(
    data: Uint8Array<ArrayBuffer>,
    suggestedName: string,
    filters: readonly FileFilter[],
  ): Promise<FileHandle | null>

  /**
   * 開いている `.tepst`（`file`）と同じフォルダに、拡張子を `.pdf` に替えた名前で PDF を書く（同じ名前で PDF を出力。#555）。
   * `file` に渡せるのは、`saveDocument` の `target` と同じく、`openDocument` などが返した `FileHandle` だけである。
   * 同じ名前の PDF があれば、その永続 ID（`/ID` の 1 つ目）が `data` と一致するときだけ黙って上書きし、違うか読めなければ
   * 書かずに `conflict` を返す。ユーザーが確かめた後に `shouldOverwrite` を `true` にして呼び直すと、確かめずに上書きする。
   * 一時ファイルに書いてから名前を変えるので、失敗しても元の PDF を壊さない。
   * `data` は、`meta.docId` のある文書から出力した PDF にする（`docId` が無いと、別の文書の PDF と永続 ID が一致しうる）。
   * 覚えのない `file`・永続 ID の無い `data`・使えない環境（`capabilities.sameNamePdf` が `false`）は `INTERNAL`、
   * ほかのアプリが PDF を開いていて書けないときは `FILE_IN_USE`、そのほかの読み書きの失敗は `IO` で失敗する
   */
  saveSameNamePdf(file: FileHandle, data: Uint8Array<ArrayBuffer>, shouldOverwrite: boolean): Promise<SameNamePdfResult>

  /** 最近使ったファイルの一覧（新しい順）。`id` は不透明な識別子でパスを含まない */
  recentFiles(): Promise<RecentFile[]>

  /** 最近使ったファイルを `id` で開く。覚えのない `id` は `INTERNAL` で失敗する */
  openRecentFile(id: string): Promise<OpenedFile>

  /** アプリ設定を読む。保存されていなければ既定値を返す */
  getSettings(): Promise<AppSettings>

  /** アプリ設定の一部を更新して保存する */
  setSettings(patch: Partial<AppSettings>): Promise<void>

  /** ウィンドウのタイトルを設定する（`docs/04_frontend.md` §5） */
  setWindowTitle(title: string): Promise<void>

  /** ウィンドウを閉じる要求を出す（`onBeforeClose` を経由する） */
  requestClose(): Promise<void>

  /**
   * ウィンドウを閉じる前に呼ばれるハンドラを登録する（未保存の確認。`docs/04_frontend.md` §2）。
   * ハンドラが `true` を返せば閉じ、`false` を返せば閉じるのを取り消す。
   * Web 版の `beforeunload` は同期判定になるため、確認が不要な場合や即時に拒否できる場合は同期で `boolean` を返せる。
   */
  onBeforeClose(handler: () => boolean | Promise<boolean>): Unsubscribe
}
