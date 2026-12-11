// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)

import { createBlockId, createDocStore, mountStructuredEditor, toMathStyle, toSavedDocument } from '@tepst/editor-core'
import {
  createDefaultDocument,
  DEFAULT_APP_SETTINGS,
  DEFAULT_EDITOR_ZOOM,
  EDITOR_ZOOM_STEP,
  isDocumentSettingsShape,
  isErrorCode,
  isTepstError,
  MAX_EDITOR_ZOOM,
  MIN_EDITOR_ZOOM,
  normalizeEditorZoom,
} from '@tepst/platform'

import { version } from '../package.json'
import { createAssetUrls } from './asset-urls'
import { createBackgroundCheck } from './background-check'
import { createDocumentAssets } from './document-assets'
import {
  applyDocumentSettingsItems,
  differingDocumentSettingsItems,
  isSameDocumentSettings,
  isValidDocumentSettings,
} from './document-settings'
import { buildEditorContextMenu } from './editor-context-menu'
import {
  figureWidthError,
  isFigureAlign,
  isFigureWidthMode,
  isSameFigureEditingValue,
  readFigureEditingValue,
  toFigureUpdate,
} from './figure-editing'
import { loadThirdPartyLicenses } from './licenses'
import { createMathChecks, MATH_CHECK_TIMEOUT_MS } from './math-check'
import { createMathPreview, isMathSyntax } from './math-preview'
import { createCachedMathRenderer } from './math-renderer'
import { buildMenu, menuCommandItems } from './menu'
import { ACTION, describeMenu, PLACEHOLDER, RECENT } from './menu-presentation'
import { resolveShortcutBindings } from './shortcuts'
import { createStore } from './store'
import { findUnusedImages, keepUsedImages } from './unused-images'

import type { ActionArgs, ActionId, ActionInfo } from './action'
import type {
  AppNotification,
  AppState,
  DialogId,
  DocumentState,
  FigureEditingState,
  FileOperationState,
  MathEditingState,
  MathEditingValue,
  PdfExportState,
  RawTypstEditingState,
} from './app-state'
import type { EditorContextMenu } from './editor-context-menu'
import type { ThirdPartyLicenses } from './licenses'
import type { Menu, MenuActionId } from './menu'
import type { DevActionContext, PlaceholderAction, PlaceholderActionId } from './placeholder-action'
import type { ResolvedShortcut } from './shortcuts'
import type { ReadableStore, Unsubscribe } from './store'
import type { CheckUsedAssets } from './unused-images'
import type {
  DocState,
  EditorCommand,
  EditorContextPoint,
  FigureLabels,
  FigureTarget,
  ImageFilesRequest,
  MathInsertCommandName,
  MathOpenRequest,
  MathTarget,
  MathUpdateResult,
  RawTypstOpenRequest,
  StructuredEditor,
} from '@tepst/editor-core'
import type {
  AppSettings,
  Diagnostic,
  DocumentSettings,
  EngineApi,
  ErrorCode,
  AssetStoreHandle,
  FileHandle,
  MathMode,
  NativeMenu,
  OpenedFile,
  PickedAsset,
  PlatformApi,
  TepstDocument,
} from '@tepst/platform'

/** UI から見えるアプリの状態と操作。UI フレームワークに依存しない（ADR-0007） */
export interface AppApi {
  /** 状態。UI フレームワーク側のアダプタから購読する */
  readonly state: ReadableStore<AppState>
  /**
   * 操作はすべて Action の ID で実行する。
   * 実行できない状態（`describe(id).canRun` が `false`）のときは何もしない。
   * 失敗は reject せず `state` に入れる。呼ぶ側の部品がエラーの処理を持たなくて済むようにするため。
   */
  run: <K extends ActionId>(id: K, ...args: ActionArgs<K>) => Promise<void>
  /** Action の表示名の i18n キーと、いま実行できるか */
  describe: (id: ActionId) => ActionInfo
  /** 裏の組版診断が指す RawTypst を現在の文書で開けるか */
  canOpenTypesettingDiagnostic: (diagnostic: Diagnostic) => boolean
  /**
   * エディタ本体（Tiptap の DOM）を画面の要素に取り付け、取り外す関数を返す。
   * エディタは 1 つだけで、別の要素に取り付けると前のものは取り外す。取り外しても文書と Undo の履歴は残る。
   * `isMenuOpen` には画面内のメニューの開閉をその場で読める関数を渡す。
   */
  mountEditor: (element: HTMLElement, isMenuOpen?: () => boolean) => Unsubscribe
  /** 本文の変換中・ポップアップ表示中・数式編集中を避け、本文の選択範囲を保ってフォーカスを戻す */
  focusEditor: () => void
  /** 本文のコンテキストメニュー。座標を省くと現在の選択位置で開く。 */
  editorContextMenu: (point?: EditorContextPoint) => EditorContextMenu | undefined
  /** 本文で IME の変換中か */
  isEditorComposing: () => boolean
  /**
   * 本文の NodeView に出す文言（図の「読み込み中」「画像が無い」など）を、画面の翻訳で引き直す（#492）。
   * 言語が替わったときにも呼ぶ。取り付けているエディタと、後で取り付けるエディタに反映する
   */
  updateEditorLabels: (translate: (key: string) => string) => void
  /**
   * 開発版だけに出す未実装の項目（04 §5.5）。本番版では空。
   * 入口が `createAppApi` の `options.placeholderActions` で渡したものをそのまま返す。
   */
  readonly placeholderActions: readonly PlaceholderAction[]
  /**
   * 開発版だけの項目を実行する（04 §5.5）。処理を持つ項目（デバッグ。#322）は処理を実行し、投げた値を操作の失敗として通知する。
   * 処理を持たない項目（未実装）は「未実装」の警告の通知を出す。
   * 登録されていない ID（本番版ではすべて）では何もしない。`run`・`describe` は本物の Action だけを扱い、未実装の項目を含まない。
   */
  runPlaceholder: (id: PlaceholderActionId) => Promise<void>
  /**
   * メニューの構成（04 §5.6）。開発版は未実装の項目を含み、本番版は含まない。作ったときに決まり、変わらない。
   * 押せるか・チェックの状態は、各 Action の `describe` で取る。
   */
  readonly menu: readonly Menu[]
  /** 画面内と OS のメニューが共有する、現在の表示データ。 */
  describeMenu: (translate: (key: string) => string) => readonly NativeMenu[]
  /** 現在のメニューにある項目を選ぶ。Action の実行可否は実行時にも確かめる。 */
  selectMenuItem: (id: string) => Promise<void>
  /** 画面の状態や翻訳が変わったとき、対応するシェルにメニューを反映する。 */
  updateNativeMenu: (translate: (key: string) => string) => void
  /**
   * 実行環境向けに解決済みのショートカット割り当ての一覧（04 §5.7）。
   * 画面全体のキーリスナーが、ここから割り当て・範囲・既定動作の抑止を読み取って `run` を呼ぶ。
   */
  readonly shortcuts: readonly ResolvedShortcut[]
  /**
   * 画面内にメニューを出すか（04 §5.6）。Web 版は OS のメニューを使えないので出す。
   * デスクトップは OS のメニューバーに出す（01 Q-09。#138）ので、本番版では出さず、開発版だけ UI の調整のために出す。
   * 開発版かどうかは自分では判定せず、入口が未実装の項目を渡したか（開発版の入口だけが渡す。04 §5.5）で決める。
   */
  readonly showsInScreenMenu: boolean
  /** アプリのバージョン（`package.json` の `version`） */
  readonly appVersion: string
  /** 第三者ライセンス一覧を遅延読み込みする */
  loadThirdPartyLicenses: () => Promise<ThirdPartyLicenses>
  /** アプリを終了し、組版のタイマーとセッションを解放する */
  dispose: () => Promise<void>
}

/** Action の定義。ID ごとに 1 件、抜けがあれば型検査で落ちる */
type ActionTable = {
  readonly [K in ActionId]: {
    readonly labelKey: string
    readonly canRun: () => boolean
    readonly pressed?: () => boolean | undefined
    readonly execute: (...args: ActionArgs<K>) => Promise<void>
  }
}

const PDF_FILE_NAME = 'document.pdf'

// 保存ダイアログに出る名前。形式の名前そのものなので、i18n のキーを通さない
const PDF_FILE_FILTERS = [{ name: 'PDF', extensions: ['pdf'] }]

/**
 * PDF を書いた結果。`conflict` は、同じ名前の PDF が別の文書のもので、書かなかった（#556）。
 * 確認の後に書き直すため、出力した PDF と書き先の文書を持つ
 */
type PdfWriteResult =
  | { readonly status: 'written'; readonly name: string }
  | { readonly status: 'cancelled' }
  | {
      readonly status: 'conflict'
      readonly name: string
      readonly file: FileHandle
      readonly data: Uint8Array<ArrayBuffer>
    }

// version:bump がルートと各 package の版を同時に更新する。app-core の版をアプリ版として記録する。
const GENERATOR = `tepst/${version}`

/** 新しい文書。起動したときと「新規」で使う。エディタで打ち始められるよう、空の段落を 1 つ持たせる（保存では落とす。05 §4.2） */
const newDocument = (settings: DocumentSettings = DEFAULT_APP_SETTINGS.defaultDocumentSettings): TepstDocument => {
  const document = createDefaultDocument(new Date().toISOString(), GENERATOR)
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  document.meta.docId = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  document.settings = structuredClone(settings)
  document.body = [{ type: 'paragraph', id: createBlockId(), children: [] }]
  return document
}

/** アプリの既定の文書の設定。保存された値が文書として正しくなければ、既定値に戻す（ADR-0011） */
const validAppDocumentSettings = (settings: AppSettings): DocumentSettings => {
  // 設定ファイルは手で壊されうるので、構造（キーと型）と中身を確かめる（壊れていたら既定値）
  const candidate: unknown = settings.defaultDocumentSettings
  return isDocumentSettingsShape(candidate) && isValidDocumentSettings(candidate)
    ? candidate
    : DEFAULT_APP_SETTINGS.defaultDocumentSettings
}

/** ダイアログを出す項目の集合。壊れた値は空の集合（ダイアログを出さない） */
const dialogItemsOf = (settings: AppSettings): readonly string[] => {
  const candidate: unknown = settings.documentSettingsDialogItems
  return Array.isArray(candidate) ? candidate.filter((item): item is string => typeof item === 'string') : []
}

/**
 * ドロップ・貼り付けで取り込む画像の 1 枚の上限（03 §5。tepst-native の `LIMITS.entry` と同じ 64 MiB。等しい大きさは取り込める）。
 * 超えるものは、バイト列を読む（`arrayBuffer()`）前に断る（#493）
 */
export const MAX_IMAGE_FILE_BYTES = 64 * 1024 * 1024

/** 投げられた値を、画面が文言を引けるエラーコードにする（未知のものは `INTERNAL`。10 §4） */
const toErrorCode = (error: unknown): ErrorCode =>
  isTepstError(error) && isErrorCode(error.code) ? error.code : 'INTERNAL'

const toDocumentState = (doc: DocState): DocumentState => ({
  fileName: doc.file?.name ?? null,
  isDirty: doc.isDirty,
  canUndo: doc.canUndo,
  canRedo: doc.canRedo,
})

const isSameDocumentState = (a: DocumentState, b: DocumentState): boolean =>
  a.fileName === b.fileName && a.isDirty === b.isDirty && a.canUndo === b.canUndo && a.canRedo === b.canRedo

/** `createAppApi` の追加の設定 */
export interface AppApiOptions {
  /**
   * 開発版だけに出す未実装の項目。入口がビルド時の定数で選んで渡す（04 §5.5）。
   * 本番版は渡さない（空）。app-core はビルドの種類を自分では判定しない。
   */
  readonly placeholderActions?: readonly PlaceholderAction[]
  /**
   * アプリのビルド識別子。開発版の入口がビルド時の定数から渡す（04 §5.5・#397）。
   * 本番版や取得できない環境では渡さない（`undefined`）。
   */
  readonly appBuildId?: string | undefined
}

/** apps/* が Platform と Engine の実装を渡して AppApi を作る。画面（packages/app）にはこの戻り値だけを渡す */
export const createAppApi = (platform: PlatformApi, engine: EngineApi, options: AppApiOptions = {}): AppApi => {
  const docStore = createDocStore({ document: newDocument() })
  const store = createStore<AppState>({
    document: toDocumentState(docStore.getSnapshot()),
    documentSettings: docStore.getSnapshot().document.settings,
    pdfExport: { status: 'idle' },
    pdfDiagnostics: null,
    previewPages: [],
    typesetting: {
      pageCount: null,
      diagnostics: null,
      elapsedMs: null,
      isStale: true,
      isRunning: false,
      errorCode: null,
    },
    fileOperation: { status: 'idle' },
    notifications: [],
    editor: { revision: 0, showEditingMarks: false },
    settings: DEFAULT_APP_SETTINGS,
    isSettingsReady: false,
    recentFiles: [],
    dialog: null,
    unusedImages: null,
    sameNamePdfConflict: null,
    documentSettingsMismatch: [],
    commandPaletteOpen: false,
    mathEditing: null,
    rawTypstEditing: null,
    figureEditing: null,
  })

  let mountedEditor: StructuredEditor | undefined
  let isEditorMenuOpen: (() => boolean) | undefined
  const isEditorComposing = (): boolean => mountedEditor?.isComposing() === true
  const hasInlineEditing = (): boolean => {
    const { mathEditing, rawTypstEditing, figureEditing } = store.getSnapshot()
    return mathEditing !== null || rawTypstEditing !== null || figureEditing !== null
  }
  const focusEditor = (): void => {
    const { dialog, commandPaletteOpen: isPaletteOpen } = store.getSnapshot()
    if (dialog !== null || isPaletteOpen || hasInlineEditing() || isEditorMenuOpen?.() === true) {
      return
    }
    if (!isEditorComposing()) mountedEditor?.focus()
  }
  const math = createCachedMathRenderer(() => engine.openMathRenderer())
  const setMathEditing = (mathEditing: MathEditingState | null): void => {
    store.setState({ ...store.getSnapshot(), mathEditing })
  }
  const setRawTypstEditing = (rawTypstEditing: RawTypstEditingState | null): void => {
    store.setState({ ...store.getSnapshot(), rawTypstEditing })
  }
  const setFigureEditing = (figureEditing: FigureEditingState | null): void => {
    store.setState({ ...store.getSnapshot(), figureEditing })
  }
  const mathPreview = createMathPreview({
    render: math.render,
    getStyle: () => toMathStyle(docStore.getSnapshot().document),
    publish: (preview) => {
      const editing = store.getSnapshot().mathEditing
      if (editing !== null) setMathEditing({ ...editing, preview })
    },
  })
  const mathChecks = createMathChecks(engine, () => {
    if (isDisposed) return
    const current = store.getSnapshot()
    if (current.mathEditing === null) return
    store.setState({ ...current, editor: { ...current.editor, revision: current.editor.revision + 1 } })
  })
  /** 文書の設定の、式の外へ移す句読点（`settings.math.trailingPunctuation`） */
  const trailingPunctuation = (): readonly string[] => docStore.getSnapshot().document.settings.math.trailingPunctuation
  /** 確定で文書に入れる値。`latex-gui` の式を編集したら `latex` にする（06 §2） */
  const committedValue = ({ src, syntax }: MathEditingValue): MathEditingValue => ({
    src,
    syntax: syntax === 'latex-gui' ? 'latex' : syntax,
  })
  /** 確定で検査の結果を待っているか。待つ間は、入力・ほかの確定・取消を受け付けない（04 §4.4） */
  const isMathCommitting = (): boolean => store.getSnapshot().mathEditing?.isCommitting === true
  const background = createBackgroundCheck(engine, {
    getInput: docStore.getSnapshot,
    isBlocked: () => mountedEditor?.isComposing() === true || mountedEditor?.hasPendingChanges() === true,
    isPreviewOpen: () => store.getSnapshot().settings.viewMode === 'split',
    getState: () => store.getSnapshot().typesetting,
    setState: (typesetting, pages) => {
      const current = store.getSnapshot()
      const editing = current.rawTypstEditing
      // 画面がまだ範囲を反映していない間に文書が変わった場合も、古い範囲を渡さない。
      const rawTypstEditing =
        editing?.diagnosticSelection?.range !== undefined && !background.hasCurrentDiagnostics()
          ? { ...editing, diagnosticSelection: undefined }
          : editing
      store.setState({ ...current, typesetting, previewPages: pages ?? current.previewPages, rawTypstEditing })
    },
  })
  const documentAssets = createDocumentAssets(platform, docStore, background.reset)
  // 図の画像の URL。エディタを付け直しても、同じ画像の URL を使い回す（#490）
  const assetUrls = createAssetUrls(platform, docStore)
  let checkedDocument = docStore.getSnapshot().document

  // 文書の通知はエディタの側で debounce され、変換中は止まる。画面に要るものが変わったときだけ状態を替える
  const unsubscribeDocument = docStore.subscribe(() => {
    const nextDocument = docStore.getSnapshot().document
    if (nextDocument !== checkedDocument) {
      checkedDocument = nextDocument
      background.changed()
    }
    const current = store.getSnapshot()
    const document = toDocumentState(docStore.getSnapshot())
    const documentSettings = nextDocument.settings
    if (!isSameDocumentState(current.document, document) || current.documentSettings !== documentSettings) {
      store.setState({
        ...current,
        document,
        documentSettings,
        fileOperation:
          document.isDirty && current.fileOperation.status === 'saved' ? { status: 'idle' } : current.fileOperation,
      })
    }
  })

  const initialDocument = docStore.getSnapshot().document
  let isStartupFocusPending = true
  let cancelStartupFocus: (() => void) | undefined
  let isDisposed = false
  let isFileBusy = false
  // 図の NodeView の文言。画面が `updateEditorLabels` で渡すまでは空
  let figureLabels: FigureLabels | undefined
  // 開いた文書の設定の確認を、別のダイアログが開いていて出せなかった。そのダイアログが閉じたら出す
  let isMismatchOfferPending = false
  let pendingDiscard: 'new' | 'open' | 'opened' | 'openRecent' | 'closeDocument' | 'close' | null = null
  let pendingOpened: { opened: OpenedFile; shouldKeepOpenFailure: boolean } | null = null
  let pendingRecentId: string | null = null
  let pendingCloseResolve: ((canClose: boolean) => void) | null = null
  let pdfDocumentGeneration = 0
  let isPdfBusy = false
  /**
   * 使っていない画像の削除（#503）の確認を待つ間の、対象と、探したときの文書・置き場。確認の後に、替わっていないことを確かめる
   */
  let pendingUnusedImages: {
    readonly document: TepstDocument
    readonly assets: AssetStoreHandle
    readonly ids: readonly string[]
  } | null = null
  /** 「保存で書かない」の印を付けたことのある置き場。保存の前に、印を確かめ直す（#503 の手順 4） */
  const markedStores = new Set<string>()
  /**
   * 同じ名前で PDF に出力するとき（#556）、同じ名前の PDF が別の文書のものだったので、確認を待っている PDF。
   * `generation` は出力を始めたときの `pdfDocumentGeneration` で、確認の間に文書が替わったら書かない
   */
  let pendingSameNamePdf: {
    readonly file: FileHandle
    readonly name: string
    readonly data: Uint8Array<ArrayBuffer>
    readonly generation: number
  } | null = null
  /**
   * 保存の前に確かめられず、印を全部外した（削除を取り消した）置き場。その後の保存が成功したときに知らせる。
   * 確かめ直した保存を取り消した・失敗したときも、次に成功した保存で知らせるため、置き場ごとに覚える
   */
  const removalIgnoredStores = new Set<string>()

  const refreshRecentFiles = async (): Promise<void> => {
    try {
      const recentFiles = await platform.recentFiles()
      if (!isDisposed) {
        store.setState({ ...store.getSnapshot(), recentFiles })
      }
    } catch {
      // 最近使ったファイルの取得の失敗は編集を妨げない
    }
  }

  let editedSettings: Partial<AppState['settings']> = {}
  /**
   * 設定の読み込み前に作った白紙の文書（起動時の最初の文書・早すぎた新規）に、保存された既定の文書の設定を適用する。
   * 保留中の入力を先に文書へ入れ、入力・Undo の履歴・IME の変換中・ファイルのいずれかがあれば替えない。
   * 替えなかった無題の文書は、既定と違う項目があれば確認のダイアログを出す（入力を失わないため）
   */
  const replaceBlankDocumentOrOffer = (appDocumentSettings: DocumentSettings): void => {
    docStore.flush()
    const snapshot = docStore.getSnapshot()
    if (snapshot.file !== null) return
    const isBlank = !snapshot.isDirty && !snapshot.canUndo && mountedEditor?.isComposing() !== true
    if (isBlank) {
      if (!isSameDocumentSettings(snapshot.document.settings, appDocumentSettings)) {
        docStore.load({ ...snapshot.document, settings: structuredClone(appDocumentSettings) }, null, null)
        background.reset()
      }
      return
    }
    // IME の変換中にダイアログでフォーカスを奪わない
    if (mountedEditor?.isComposing() !== true) offerDocumentSettingsMismatch()
  }

  const loadInitialSettings = async (): Promise<void> => {
    try {
      const settings = await platform.getSettings()
      if (!isDisposed) {
        const current = store.getSnapshot()
        const loaded = { ...settings, ...editedSettings }
        const next = {
          ...loaded,
          editorZoom: normalizeEditorZoom(loaded.editorZoom),
          defaultDocumentSettings: validAppDocumentSettings(loaded),
          documentSettingsDialogItems: dialogItemsOf(loaded),
        }
        store.setState({ ...current, settings: next })
        if (next.viewMode !== current.settings.viewMode) background.modeChanged()
        replaceBlankDocumentOrOffer(next.defaultDocumentSettings)
      }
    } catch {
      // 起動時の設定読み込みに失敗しても既定値で継続する
    } finally {
      if (!isDisposed) store.setState({ ...store.getSnapshot(), isSettingsReady: true })
    }
  }

  let settingsWrite: Promise<void> | null = null
  let unsavedSettings: typeof editedSettings = {}
  let isEditorZoomSaveFailed = false
  const saveSettings = (patch: typeof editedSettings, shouldReportFailure = false): Promise<void> => {
    editedSettings = { ...editedSettings, ...patch }
    const current = store.getSnapshot()
    const settings = { ...current.settings, ...patch }
    store.setState({ ...current, settings })
    if (settings.viewMode !== current.settings.viewMode) background.modeChanged()
    const previousWrite = settingsWrite
    const writeSettings = async (): Promise<void> => {
      await previousWrite
      // 前回失敗した項目も再送する。同じ項目があれば後から選んだ値を使う。
      unsavedSettings = { ...unsavedSettings, ...patch }
      try {
        await platform.setSettings(unsavedSettings)
        const isPreviousZoomSaveFailed = isEditorZoomSaveFailed
        unsavedSettings = {}
        isEditorZoomSaveFailed = false
        if (!isDisposed) {
          const latest = store.getSnapshot()
          const notifications = latest.notifications.filter(
            (item) => !(item.kind === 'operationFailed' && item.operation === 'saveSettings'),
          )
          if (notifications.length !== latest.notifications.length || isPreviousZoomSaveFailed) {
            store.setState({ ...latest, notifications })
          }
        }
      } catch (error) {
        isEditorZoomSaveFailed = unsavedSettings.editorZoom !== undefined
        if (shouldReportFailure && !isDisposed) notifyFailure('saveSettings', toErrorCode(error))
        else if (isEditorZoomSaveFailed && !isDisposed) store.setState({ ...store.getSnapshot() })
      } finally {
        if (settingsWrite === write) settingsWrite = null
      }
    }
    const write = writeSettings()
    settingsWrite = write
    return write
  }

  const resolvePendingClose = (canClose: boolean): void => {
    const resolve = pendingCloseResolve
    pendingCloseResolve = null
    resolve?.(canClose)
  }

  const handleBeforeClose = (): boolean | Promise<boolean> => {
    docStore.flush()
    if (isFileBusy) return false
    // すでに別の確認ダイアログ（新規・開くなど）が開いている間は上書きせず、閉じる要求を拒否する
    if (store.getSnapshot().dialog !== null || pendingDiscard !== null || pendingCloseResolve !== null) {
      return false
    }
    // 閉じる要求を受けるときだけ、編集中の数式や RawTypst を文書に入れてから未保存かを見る。確定できなければ閉じない
    if (!commitActiveEditing()) return false
    if (!docStore.getSnapshot().isDirty) {
      // 待っている間に始まった編集や書き込みも含めて、閉じられるか確かめ直す。
      if (platform.kind !== 'web' && settingsWrite !== null) {
        return (async () => {
          await settingsWrite
          return handleBeforeClose()
        })()
      }
      return true
    }
    // Web 版の beforeunload は同期イベントであり、ブラウザ標準の離脱確認に委ねるためアプリ内ダイアログは開かない
    if (platform.kind === 'web') return false
    pendingDiscard = 'close'
    setDialog('discard')
    return new Promise<boolean>((resolve) => {
      pendingCloseResolve = resolve
    })
  }

  const unsubscribeBeforeClose = platform.onBeforeClose(handleBeforeClose)
  const settingsReady = loadInitialSettings()
  void refreshRecentFiles()

  let notificationId = 0
  const notify = (notification: AppNotification): void => {
    const current = store.getSnapshot()
    const notifications = current.notifications.filter((item) => {
      if (item.kind === 'operationFailed' && notification.kind === 'operationFailed') {
        return item.operation !== notification.operation
      }
      // 開発版の通知は重大度ごとに 1 件（トーストの見本を並べて見られるように）
      if (item.kind === 'devMessage' && notification.kind === 'devMessage') {
        return item.severity !== notification.severity
      }
      return item.kind !== notification.kind
    })
    store.setState({ ...current, notifications: [...notifications, notification] })
  }

  const notifyFailure = (
    operation: Extract<AppNotification, { kind: 'operationFailed' }>['operation'],
    errorCode: ErrorCode,
  ): void => {
    notify({ id: ++notificationId, severity: 'error', kind: 'operationFailed', operation, errorCode })
  }

  const updateAbort = new AbortController()
  const checkForAppUpdate = async (): Promise<void> => {
    if (platform.kind === 'web' || platform.checkForAppUpdate === undefined) return
    try {
      const signal = AbortSignal.any([updateAbort.signal, AbortSignal.timeout(5000)])
      const newVersion = await platform.checkForAppUpdate(version, signal)
      if (newVersion !== null && !signal.aborted) {
        notify({ id: ++notificationId, severity: 'info', kind: 'appUpdateAvailable', version: newVersion })
      }
    } catch {
      // オフラインや取得の失敗でも、起動と編集を続ける。
    }
  }

  const checkSandbox = async (): Promise<void> => {
    if (platform.isSandboxDisabled === undefined) return
    try {
      if ((await platform.isSandboxDisabled()) && !isDisposed) {
        notify({ id: ++notificationId, severity: 'warning', kind: 'sandboxDisabled' })
      }
    } catch {
      // 確かめられなくても、起動と編集を続ける。
    }
  }

  const resetPdfState = (shouldKeepOpenFailure = false): void => {
    pdfDocumentGeneration += 1
    const current = store.getSnapshot()
    // 関連付けの次の文書を開いても、前の文書の読み込み失敗を通知に残す。
    const notifications = current.notifications.filter(
      (item) =>
        item.kind === 'appUpdateAvailable' ||
        item.kind === 'sandboxDisabled' ||
        (shouldKeepOpenFailure && item.kind === 'operationFailed' && item.operation === 'open'),
    )
    store.setState({ ...current, pdfExport: { status: 'idle' }, pdfDiagnostics: null, notifications })
  }

  const setFileOperation = (fileOperation: FileOperationState): void => {
    store.setState({ ...store.getSnapshot(), fileOperation })
  }

  /**
   * ファイル操作を 1 つずつ行う。`shouldShowStatus` を `false` にすると、ステータスバーの表示（保存済みなど）を替えない
   * （画像の挿入。文書のファイルの操作ではないため。#492）
   */
  const withFileOperation = async (operation: () => Promise<void>, shouldShowStatus = true): Promise<void> => {
    if (isFileBusy) return
    isFileBusy = true
    if (shouldShowStatus) setFileOperation({ status: 'running' })
    try {
      await operation()
    } finally {
      isFileBusy = false
      if (shouldShowStatus && store.getSnapshot().fileOperation.status === 'running') {
        setFileOperation({ status: 'idle' })
      }
      scheduleAssociatedOpen()
    }
  }

  const doNew = (): Promise<void> =>
    withFileOperation(() => {
      isMismatchOfferPending = false
      docStore.load(newDocument(validAppDocumentSettings(store.getSnapshot().settings)), null, null)
      resetPdfState()
      background.reset()
      setFileOperation({ status: 'idle' })
      return Promise.resolve()
    })

  const loadOpened = (opened: OpenedFile, shouldKeepOpenFailure: boolean): void => {
    isMismatchOfferPending = false
    docStore.load(opened.document, opened.handle, opened.assets)
    resetPdfState(shouldKeepOpenFailure)
    background.reset()
    setFileOperation({ status: 'idle' })
    if (opened.signs.detected) notify({ id: ++notificationId, severity: 'warning', kind: 'externalTool' })
    offerDocumentSettingsMismatch()
  }

  const applyOpened = (
    opened: OpenedFile,
    acceptedDocument?: DocState['document'],
    shouldKeepOpenFailure = false,
  ): void => {
    // ファイルを読む間の編集も確認する。修復済みの id は読み込みの clean 基準にする。
    docStore.flush()
    const current = docStore.getSnapshot()
    if (current.isDirty && current.document !== acceptedDocument) {
      pendingOpened = { opened, shouldKeepOpenFailure }
      pendingDiscard = 'opened'
      setDialog('discard')
      return
    }
    loadOpened(opened, shouldKeepOpenFailure)
    void refreshRecentFiles()
  }

  const reportOpenFailure = (error: unknown): void => {
    const errorCode = toErrorCode(error)
    setFileOperation({ status: 'failed', errorCode, operation: 'open' })
    notifyFailure('open', errorCode)
  }

  const doOpen = (acceptedDocument?: DocState['document']): Promise<void> =>
    withFileOperation(async () => {
      try {
        const opened = await platform.openDocument()
        if (opened === null) return
        // 比較に使う既定の文書の設定は、設定の読み込みが終わってから読む（失敗しても完了する）
        await settingsReady
        applyOpened(opened, acceptedDocument)
      } catch (error: unknown) {
        reportOpenFailure(error)
      }
    })

  const doOpenRecent = (id: string, acceptedDocument?: DocState['document']): Promise<void> =>
    withFileOperation(async () => {
      try {
        const opened = await platform.openRecentFile(id)
        await settingsReady
        applyOpened(opened, acceptedDocument)
      } catch (error: unknown) {
        reportOpenFailure(error)
      }
    })

  const requestReplace = (operation: 'new' | 'open' | 'closeDocument'): Promise<void> => {
    if (!commitActiveEditing()) return Promise.resolve()
    docStore.flush()
    if (docStore.getSnapshot().isDirty) {
      pendingDiscard = operation
      setDialog('discard')
      return Promise.resolve()
    }
    return operation === 'open' ? doOpen() : doNew()
  }

  const requestOpenRecent = (id: string): Promise<void> => {
    if (!commitActiveEditing()) return Promise.resolve()
    docStore.flush()
    if (docStore.getSnapshot().isDirty) {
      pendingRecentId = id
      pendingDiscard = 'openRecent'
      setDialog('discard')
      return Promise.resolve()
    }
    return doOpenRecent(id)
  }

  /**
   * 文書を独立したセッションで `check` し、組版で読んだアセットを返す（#503）。`renderPdf` と同じく、裏の組版の世代を進めず、
   * 編集中の文書や裏の組版の結果とも混ざらない。`usedAssets` が無い（組版の失敗・枠にした内容がある）・セッションを開けない・
   * 検査に失敗したときは `undefined`（使っている画像を確かめられない）
   */
  const checkUsedAssets: CheckUsedAssets = async (document, assets) => {
    let session: Awaited<ReturnType<EngineApi['open']>>
    try {
      session = await engine.open({ assets })
    } catch {
      return undefined
    }
    try {
      return (await session.check(document, { generation: 0 })).usedAssets ?? undefined
    } catch {
      return undefined
    } finally {
      try {
        await session.close()
      } catch {
        // 閉じる失敗は、確かめた結果を変えない
      }
    }
  }

  /** 使っていない画像の削除で、文書・置き場が替わっていないか（`flush()` の後に呼ぶ） */
  const isSameUnusedImagesTarget = (document: TepstDocument, assets: AssetStoreHandle): boolean => {
    const current = docStore.getSnapshot()
    return current.document === document && current.assets?.id === assets.id
  }

  /**
   * 使っていない画像を探し、あれば確認のダイアログを出す（#503。04 §2.1）。ファイル操作として 1 つずつ行い、探す間は
   * 保存・開くなどを始めない。探す間に文書が編集された・ほかのダイアログやコマンドパレット・エディタのメニュー・編集部品が開いた・
   * IME の変換が始まったときは、確認でそれを奪わずにやり直させる（`focusEditor` がフォーカスを奪わない条件と同じ）
   */
  const searchUnusedImages = (): Promise<void> =>
    withFileOperation(async () => {
      if (!commitActiveEditing()) return
      docStore.flush()
      const snapshot = docStore.getSnapshot()
      const assets = snapshot.assets
      if (assets === null) {
        notify({ id: ++notificationId, severity: 'info', kind: 'noUnusedImages' })
        return
      }
      try {
        const result = await findUnusedImages(platform, checkUsedAssets, toSavedDocument(snapshot.document), assets)
        if (isDisposed) return
        docStore.flush()
        if (!isSameUnusedImagesTarget(snapshot.document, assets)) {
          notify({ id: ++notificationId, severity: 'warning', kind: 'unusedImagesChanged' })
          return
        }
        if (result.status === 'none') {
          notify({ id: ++notificationId, severity: 'info', kind: 'noUnusedImages' })
          return
        }
        if (result.status === 'notChecked') {
          notify({ id: ++notificationId, severity: 'warning', kind: 'unusedImagesNotChecked' })
          return
        }
        const current = store.getSnapshot()
        if (
          current.dialog !== null ||
          current.commandPaletteOpen ||
          isEditorMenuOpen?.() === true ||
          hasInlineEditing() ||
          isEditorComposing()
        ) {
          notify({ id: ++notificationId, severity: 'warning', kind: 'unusedImagesChanged' })
          return
        }
        pendingUnusedImages = {
          document: snapshot.document,
          assets,
          ids: result.assets.map((asset) => asset.id),
        }
        store.setState({
          ...current,
          dialog: 'removeUnusedImages',
          unusedImages: {
            count: result.assets.length,
            totalBytes: result.assets.reduce((total, asset) => total + asset.size, 0),
          },
          documentSettingsMismatch: [],
          commandPaletteOpen: false,
        })
      } catch (error: unknown) {
        if (!isDisposed) notifyFailure('removeUnusedImages', toErrorCode(error))
      }
    }, false)

  /**
   * 確認した画像に「保存で書かない」の印を付け、文書を未保存にする（#503）。置き場の実体は消さないので、保存の後も
   * Undo で図を戻せる。確認の間に文書・置き場が替わっていたら、印を付けずにやり直させる
   */
  const confirmRemoveUnusedImages = (): Promise<void> =>
    withFileOperation(async () => {
      const pending = pendingUnusedImages
      pendingUnusedImages = null
      setDialog(null)
      if (pending === null) return
      docStore.flush()
      if (!isSameUnusedImagesTarget(pending.document, pending.assets)) {
        notify({ id: ++notificationId, severity: 'warning', kind: 'unusedImagesChanged' })
        focusEditor()
        return
      }
      // 印を付けられたかが分からない失敗でも、保存の前に確かめ直す
      markedStores.add(pending.assets.id)
      removalIgnoredStores.delete(pending.assets.id)
      try {
        await platform.setAssetsExcluded(pending.assets, pending.ids, true)
        if (isDisposed) return
        if (docStore.getSnapshot().assets?.id === pending.assets.id) docStore.markAssetsChanged()
        notify({ id: ++notificationId, severity: 'info', kind: 'unusedImagesRemoved', count: pending.ids.length })
      } catch (error: unknown) {
        if (!isDisposed) notifyFailure('removeUnusedImages', toErrorCode(error))
      }
      focusEditor()
    }, false)

  const save = (isNewFile: boolean): Promise<void> =>
    withFileOperation(async () => {
      if (!commitActiveEditing()) return
      docStore.flush()
      const snapshot = docStore.getSnapshot()
      const document = toSavedDocument(snapshot.document)
      const target = isNewFile || !platform.capabilities.overwriteSave ? undefined : (snapshot.file ?? undefined)
      try {
        const assets = await documentAssets.ensure()
        // 置き場を待つ間に文書が替わった。保存する文書はもう無い
        if (assets === null) return
        // 印を付けた後に使い始めた画像の印を外す。外せなければ保存しない（画像を黙って落とさない）
        if (markedStores.has(assets.id)) {
          const kept = await keepUsedImages(platform, checkUsedAssets, document, assets)
          if (kept !== 'marked') markedStores.delete(assets.id)
          if (kept === 'ignored') removalIgnoredStores.add(assets.id)
        }
        const file = await platform.saveDocument({ document, assets }, target)
        if (file === null) return
        // 「削除せずに保存した」は、保存が済んでから知らせる（取り消し・失敗では出さず、次に成功した保存で知らせる）
        if (removalIgnoredStores.delete(assets.id)) {
          notify({ id: ++notificationId, severity: 'warning', kind: 'unusedImagesKept' })
        }
        // 書き出しの間に文書が白紙から作り直されると、置き場も替わっている
        if (docStore.getSnapshot().assets?.id !== assets.id) background.reset()
        docStore.markSaved(file, document, assets)
        const current = store.getSnapshot()
        store.setState({
          ...current,
          fileOperation: { status: 'saved', fileName: file.name },
          notifications: current.notifications.filter(
            (item) =>
              item.kind !== 'externalTool' &&
              !(item.kind === 'operationFailed' && (item.operation === 'save' || item.operation === 'saveAs')),
          ),
        })
        void refreshRecentFiles()
      } catch (error: unknown) {
        const operation = isNewFile ? 'saveAs' : 'save'
        const errorCode = toErrorCode(error)
        setFileOperation({ status: 'failed', errorCode, operation })
        notifyFailure(operation, errorCode)
      }
    })

  /** 数式の編集を開く。開いている間は、ダイアログ・コマンドパレットを開かない（04 §4.4） */
  const openMathEditing = (target: MathTarget, mode: MathMode, value: MathEditingValue): void => {
    const preview = mathPreview.update(value, mode, { isComposing: false, isImmediate: true })
    store.setState({
      ...store.getSnapshot(),
      commandPaletteOpen: false,
      mathEditing: {
        target,
        mode,
        initial: value,
        value,
        isEdited: false,
        isComposing: false,
        isCommitting: false,
        preview,
      },
    })
  }

  /** 数式の編集を閉じる。文書は変えない。届いていない組版の結果は捨てる */
  const closeMathEditing = (): void => {
    mathPreview.stop()
    mathChecks.clear()
    if (store.getSnapshot().mathEditing !== null) setMathEditing(null)
  }

  /**
   * 今の編集中の数式を確定した場合に文書が変わるか。
   * `latex-gui` は編集されていれば `latex` へ変わるため変更あり。
   * 末尾の句読点を外へ移せる状態とわかっている場合も変更ありとみなす
   */
  const willMathCommitChange = (editing: MathEditingState): boolean => {
    if (!editing.isEdited) return false
    const value = committedValue(editing.value)
    if (value.src !== editing.initial.src || value.syntax !== editing.initial.syntax) return true
    return mathChecks.peek(value, trailingPunctuation()) === true
  }

  const hasUncommittedMathChange = (): boolean => {
    const editing = store.getSnapshot().mathEditing
    return editing !== null && willMathCommitChange(editing)
  }

  /** 数式の編集を閉じようとした結果 */
  type MathCommitOutcome = 'closed' | 'updated' | 'unchanged' | 'blocked'

  /**
   * 数式の編集を閉じ、編集していれば文書に入れる（Undo の独立した段。04 §4.4）。
   * 編集していなければ文書を変えない（06 §2.1。値の比較ではなく `math.edit` の有無で決める）。
   * `latex-gui` の式を編集したら `latex` にする（06 §2）。対象がもう無ければ何もしない（`updateMath` が `'invalid'` を返す）。
   * エディタの IME の変換中は `updateMath` が文書を替えられないので、編集中の値を失わないよう、閉じずに残す。
   * 末尾の句読点は、式に誤りが無いと分かっているときだけ式の外へ移す（ADR-0011 の決定 7）。`shouldMove` を渡さなければ、
   * その時点で分かっている検査の結果を使い、待たない（`math.commit` のほかの確定。結果がまだ無ければ移さない）。
   * `math.commit` が検査の結果を待っている間は、ほかの確定を受け付けない。
   * `shouldPreserveSelection` が `false`（`math.commit` のキーボードでの確定）なら、式がまだ選ばれているときだけ、キャレットを式の後ろ
   * （直後の句読点の後ろ）へ移す。検査を待つ間にユーザーが選択を動かしていれば、それを保つ（04 §4.4。#639）。
   * `shouldPlaceAtClick` は本文のクリックでの確定で、選択を保ち、文書を替えたらクリックした位置にキャレットを置く。
   * 実際に更新して Undo の段を作ったなら `'updated'`、編集せずに閉じたなら `'closed'`、
   * 編集しても文書が変わらなかった（または対象が無効だった）なら `'unchanged'`、閉じられなかったなら `'blocked'` を返す
   */
  const commitMathEditing = ({
    shouldMove,
    shouldPreserveSelection = true,
    shouldPlaceAtClick = false,
  }: {
    shouldMove?: boolean | undefined
    shouldPreserveSelection?: boolean
    shouldPlaceAtClick?: boolean
  } = {}): MathCommitOutcome => {
    const editing = store.getSnapshot().mathEditing
    if (editing === null) return 'closed'
    if (editing.isCommitting || mountedEditor?.isComposing() === true) return 'blocked'
    const value = committedValue(editing.value)
    const shouldMovePunctuation =
      editing.isEdited && (shouldMove ?? mathChecks.peek(value, trailingPunctuation()) === true)
    closeMathEditing()
    const result: MathUpdateResult | undefined = editing.isEdited
      ? mountedEditor?.updateMath(editing.target, value, {
          shouldMoveTrailingPunctuation: shouldMovePunctuation,
          shouldPreserveSelection,
          shouldPlaceAtClick,
        })
      : undefined
    // 文書が変わらなかった確定でも、式が選ばれたままなら後ろへ出る（更新したときは `updateMath` が同じ段で移している）
    if (!shouldPreserveSelection) mountedEditor?.placeCaretAfterMath(editing.target)
    if (!editing.isEdited) return 'closed'
    return result === 'updated' ? 'updated' : 'unchanged'
  }

  /**
   * `math.commit`。今の値に対する検査の結果を待ってから確定する（同じ正しい入力なら、検査の応答の速さに依らず同じ文書になるように。
   * 04 §4.4）。結果がすでにあればすぐに確定する。待つ間は編集部品と入力を開いたまま保ち、結果が返ったら、
   * 同じ式の編集がまだ待っていることを確かめてから確定する。待つ間に対象が無くなれば、`bumpEditorRevision` が閉じている
   */
  const commitMathEditingAfterCheck = async (source?: 'editor-focus'): Promise<void> => {
    const editing = store.getSnapshot().mathEditing
    if (editing === null || editing.isCommitting) return
    // 本文へのフォーカスでの確定は、クリックならクリックした場所を保ち、Tab などキーボードなら明示的な確定と同じく
    // 式の後ろへ出る（04 §4.4。iwnevaf 決定 / 2026-12-11 / 会話、#639）。クリックかどうかは、待つ前に読む
    const isClick = source === 'editor-focus' && mountedEditor?.isPointerPressed() === true
    let shouldMove: boolean | undefined
    if (editing.isEdited) {
      const value = committedValue(editing.value)
      shouldMove = mathChecks.peek(value, trailingPunctuation())
      if (shouldMove === undefined) {
        setMathEditing({ ...editing, isCommitting: true })
        const isValid = await mathChecks.wait(value, trailingPunctuation(), MATH_CHECK_TIMEOUT_MS)
        const current = store.getSnapshot().mathEditing
        if (isDisposed || current?.target !== editing.target || !current.isCommitting) return
        setMathEditing({ ...current, isCommitting: false })
        shouldMove = isValid
      }
    }
    commitMathEditing({ shouldMove, shouldPreserveSelection: isClick, shouldPlaceAtClick: isClick })
    // 本文からの確定では、検査を待つ間にユーザーが移したフォーカスも保つ。
    if (source !== 'editor-focus') focusEditor()
  }

  /** RawTypst の編集を開く */
  const openRawTypstEditing = (
    target: RawTypstOpenRequest['target'],
    initialSrc: string,
    diagnosticSelection?: RawTypstEditingState['diagnosticSelection'],
  ): void => {
    store.setState({
      ...store.getSnapshot(),
      commandPaletteOpen: false,
      rawTypstEditing: {
        target,
        initialSrc,
        src: initialSrc,
        isEdited: false,
        isComposing: false,
        diagnosticSelection,
      },
    })
  }

  /** RawTypst の編集を閉じる。文書は変えない */
  const closeRawTypstEditing = (): void => {
    if (store.getSnapshot().rawTypstEditing !== null) setRawTypstEditing(null)
  }

  /**
   * RawTypst の編集を閉じ、変更していれば文書に入れる（無変更で閉じても AST と Undo 履歴を変えない）。
   * RawTypst 入力欄またはエディタの IME 変換中は閉じずに `false` を返す
   */
  const commitRawTypstEditing = (): boolean => {
    const editing = store.getSnapshot().rawTypstEditing
    if (editing === null) return true
    if (editing.isComposing || mountedEditor?.isComposing() === true) return false
    const hasChanged = editing.isEdited && editing.src !== editing.initialSrc
    closeRawTypstEditing()
    if (hasChanged) {
      mountedEditor?.updateRawTypst(editing.target, editing.src)
    }
    return true
  }

  /** 図の編集を開く（04 §4.3.1。#494）。対象の図がもう無ければ開かない */
  const openFigureEditing = (target: FigureTarget): void => {
    const figure = mountedEditor?.readFigure(target)
    if (figure === undefined) return
    const initial = readFigureEditingValue(figure)
    store.setState({
      ...store.getSnapshot(),
      commandPaletteOpen: false,
      figureEditing: {
        target,
        initialWidth: figure.width,
        initial,
        value: initial,
        isEdited: false,
        isComposing: false,
        widthError: figureWidthError(initial),
      },
    })
  }

  /** 図の編集を閉じる。文書は変えない */
  const closeFigureEditing = (): void => {
    if (store.getSnapshot().figureEditing !== null) setFigureEditing(null)
  }

  /** 図の編集を確定できるか（入力欄・本文の IME の変換中と、幅の誤りがあるときはできない） */
  const canCommitFigureEditing = (editing: FigureEditingState): boolean =>
    !editing.isComposing && editing.widthError === null && mountedEditor?.isComposing() !== true

  /**
   * 図の編集を閉じ、変更していれば文書に入れる（`updateFigure` を 1 回呼び、Undo の 1 段にする。無変更なら文書と履歴を変えない）。
   * 確定できない（変換中・幅の誤り）ときは閉じずに `false` を返す。入力を黙って失わないため
   */
  const commitFigureEditing = (): boolean => {
    const editing = store.getSnapshot().figureEditing
    if (editing === null) return true
    if (!canCommitFigureEditing(editing)) return false
    const update = toFigureUpdate(editing.initial, editing.value)
    if (update === undefined) return false
    closeFigureEditing()
    if (editing.isEdited && !isSameFigureEditingValue(editing.initial, editing.value)) {
      mountedEditor?.updateFigure(editing.target, update)
    }
    return true
  }

  const hasUncommittedFigureChange = (): boolean => {
    const editing = store.getSnapshot().figureEditing
    return editing !== null && editing.isEdited && !isSameFigureEditingValue(editing.initial, editing.value)
  }

  const commitActiveEditing = (): boolean =>
    commitMathEditing() !== 'blocked' && commitRawTypstEditing() && commitFigureEditing()

  const closeActiveEditing = (): void => {
    closeMathEditing()
    closeRawTypstEditing()
    closeFigureEditing()
  }

  const hasUncommittedRawTypstChange = (): boolean => {
    const editing = store.getSnapshot().rawTypstEditing
    return editing !== null && editing.isEdited && editing.src !== editing.initialSrc
  }

  /** editor-core の `onMathOpen`（式のクリック・選択して Enter）。別の編集パネルを開いていれば確定してから開く */
  const handleMathOpen = ({ target, mode, src, syntax }: MathOpenRequest): void => {
    const current = store.getSnapshot()
    if (current.dialog !== null || current.mathEditing?.target === target || isMathCommitting()) return
    if (!commitActiveEditing() || mountedEditor?.hasMath(target) !== true) return
    openMathEditing(target, mode, { src, syntax })
  }

  /** editor-core の `onRawTypstOpen`（クリック・選択して Enter）。別の編集パネルを開いていれば確定してから開く */
  const handleRawTypstOpen = ({ target, src }: RawTypstOpenRequest): void => {
    const current = store.getSnapshot()
    if (current.dialog !== null || current.rawTypstEditing?.target === target || isMathCommitting()) return
    if (!commitActiveEditing() || mountedEditor?.hasRawTypst(target) !== true) return
    openRawTypstEditing(target, src)
  }

  /** editor-core の `onFigureOpen`（図の画像のクリック・図を選んで Enter）。別の編集パネルを開いていれば確定してから開く */
  const handleFigureOpen = (target: FigureTarget): void => {
    const current = store.getSnapshot()
    if (current.dialog !== null || current.figureEditing?.target === target || isMathCommitting()) return
    if (!commitActiveEditing() || mountedEditor?.hasFigure(target) !== true) return
    openFigureEditing(target)
  }

  const canNavigateTypesetting = (): boolean => {
    const { dialog, commandPaletteOpen: isPaletteOpen, rawTypstEditing, figureEditing } = store.getSnapshot()
    return (
      !isDisposed &&
      dialog === null &&
      !isPaletteOpen &&
      isEditorMenuOpen?.() !== true &&
      !isEditorComposing() &&
      !isMathCommitting() &&
      rawTypstEditing?.isComposing !== true &&
      figureEditing?.isComposing !== true
    )
  }

  const findTypesettingRawTypst = (diagnostic: Diagnostic): RawTypstOpenRequest['target'] | undefined => {
    if (diagnostic.blockId === undefined || !store.getSnapshot().typesetting.diagnostics?.includes(diagnostic)) {
      return undefined
    }
    return mountedEditor?.findRawTypst(diagnostic.blockId)
  }

  const openRawTypstDiagnostic = (diagnostic: Diagnostic): Promise<void> => {
    const editor = mountedEditor
    const target = findTypesettingRawTypst(diagnostic)
    if (editor === undefined || target === undefined) return Promise.resolve()

    const editing = store.getSnapshot().rawTypstEditing
    const sameEditing = editing?.target === target ? editing : null
    if (sameEditing === null && !commitActiveEditing()) return Promise.resolve()
    const selected = editor.selectRawTypst(target)
    if (selected === undefined) return Promise.resolve()

    // 別の編集の確定で文書が替わることもあるので、範囲は移動の直前の文書と入力欄に対して確かめる。
    const range = diagnostic.range
    const isRangeUsable =
      range !== undefined &&
      background.hasCurrentDiagnostics() &&
      (sameEditing === null || sameEditing.src === selected.src) &&
      Number.isInteger(range.start) &&
      Number.isInteger(range.end) &&
      range.start >= 0 &&
      range.start <= range.end &&
      range.end <= selected.src.length
    const diagnosticSelection = { range: isRangeUsable ? range : undefined }
    if (sameEditing === null) openRawTypstEditing(selected.target, selected.src, diagnosticSelection)
    else setRawTypstEditing({ ...sameEditing, diagnosticSelection })
    return Promise.resolve()
  }

  const canInsertMath = (type: MathInsertCommandName): boolean =>
    store.getSnapshot().dialog === null && !hasInlineEditing() && (mountedEditor?.canRunCommand(type) ?? false)

  /** 既定の `syntax`（アプリ設定の `defaultMathSyntax`）で空の式を挿入し、すぐに編集を開く */
  const insertMath = (type: MathInsertCommandName): Promise<void> => {
    const editor = mountedEditor
    if (editor === undefined) return Promise.resolve()
    const syntax = store.getSnapshot().settings.defaultMathSyntax
    const target = editor.runCommand({ type, syntax })
    if (target !== false)
      openMathEditing(target, type === 'insertMathInline' ? 'inline' : 'display', { src: '', syntax })
    return Promise.resolve()
  }

  const canInsertRawTypst = (): boolean =>
    store.getSnapshot().dialog === null && !hasInlineEditing() && (mountedEditor?.canInsertRawTypst() ?? false)

  const insertRawTypst = (): Promise<void> => {
    const editor = mountedEditor
    if (editor === undefined) return Promise.resolve()
    const target = editor.insertRawTypst()
    if (target !== false) openRawTypstEditing(target, '')
    return Promise.resolve()
  }

  /**
   * 画像を挿入できるか（04 §5.1）。画像を使えない環境（Web）、設定を読み終える前（読み終えると白紙の文書を作り直すことがあり、
   * 選んだ画像が入らなくなる）、ファイル操作・ダイアログの間、数式・RawTypst の編集中、IME の変換中（`canInsertFigure` が見る）はできない
   */
  const canInsertImage = (): boolean =>
    platform.capabilities.images &&
    store.getSnapshot().isSettingsReady &&
    !isFileBusy &&
    store.getSnapshot().dialog === null &&
    !hasInlineEditing() &&
    (mountedEditor?.canInsertFigure() ?? false)

  /**
   * ダイアログで画像を選び、置き場（無ければ作る）に取り込んで、図として今の選択位置に入れる（#492）。
   * ファイル操作として 1 つずつ行うので、待つ間に新規・開く・保存は始まらない。待つ間に文書が替わったら（`pickImage` が `null`）捨てる。
   * 文書が同じなら、選んだときの位置ではなく、戻ったときの選択位置に入れる（元のブロックが消えていても入れられる）。
   * 戻ったときにエディタが無い・ダイアログや数式・RawTypst の編集が開いている・変換中なら、入れずに捨てる（取り込んだ画像は置き場に残る）
   */
  const insertImage = (): Promise<void> =>
    withFileOperation(async () => {
      try {
        const picked = await documentAssets.pickImage()
        if (picked === null || isDisposed) return
        const editor = mountedEditor
        if (editor === undefined || store.getSnapshot().dialog !== null || hasInlineEditing()) return
        // 挿入の直後は、幅 50%・中央・キャプション無し（editor-core の既定値。#487 の 4）
        if (editor.insertFigure({ asset: picked.id }) === false) return
        focusEditor()
      } catch (error: unknown) {
        if (!isDisposed) notifyFailure('insertImage', toErrorCode(error))
      }
    }, false)

  /**
   * ドロップ・貼り付けされた画像を、今の文書の置き場に取り込んで、editor-core が追っている場所に図として入れる（#493。04 §4.6）。
   * #492 と同じく `importImage` → `insertFigure` の経路で、1 枚ずつ順に行い、入れた図の後ろに次の図を並べる。
   * - 受け取ったときに画像を使えない（設定の読み込み前・ダイアログや数式・RawTypst・図の編集中）なら、何もしない。
   * - 1 枚の失敗（上限を超える・読めない・取り込めない）は通知して、次の画像に進む。上限を超えるものはバイト列を読まない。
   * - 待つ間に文書が替わった（`importImage` が `null`）・エディタを外した・場所が無くなった（開く・Undo で文書を作り直した）・
   *   ダイアログや編集が開いた・変換中で入れられないときは、残りも入れずに終える（取り込んだ画像は置き場に残る。#503）。
   * ファイル操作（`withFileOperation`）にはしない。保存の間にドロップしても捨てず、待つ間も文字を打てるようにする
   * （文書の切り替えは `documentAssets` と場所の失効で見分ける）
   */
  const insertImageFiles = async ({ files, place }: ImageFilesRequest): Promise<void> => {
    const editor = mountedEditor
    if (editor === undefined) return
    // 場所は文書を作り直す（開く・新規・Undo）と無くなるので、文書が替わったかもこれで分かる
    const canInsert = (): boolean =>
      !isDisposed &&
      mountedEditor === editor &&
      store.getSnapshot().dialog === null &&
      !hasInlineEditing() &&
      editor.hasFigurePlace(place)
    try {
      if (!platform.capabilities.images || !store.getSnapshot().isSettingsReady || !canInsert()) return
      for (const file of files) {
        if (file.size > MAX_IMAGE_FILE_BYTES) {
          notifyFailure('insertImage', 'INVALID_DOCUMENT')
          continue
        }
        let data: Uint8Array<ArrayBuffer>
        try {
          data = new Uint8Array(await file.arrayBuffer())
        } catch {
          if (!isDisposed) notifyFailure('insertImage', 'IO')
          continue
        }
        // 読む間に文書が替わったら、新しい文書の置き場に取り込まない（`importImage` は呼んだときの文書を今の文書として扱う）
        if (!canInsert()) return
        let picked: PickedAsset | null
        try {
          picked = await documentAssets.importImage(data)
        } catch (error: unknown) {
          if (!isDisposed) notifyFailure('insertImage', toErrorCode(error))
          continue
        }
        if (picked === null || !canInsert()) return
        if (editor.insertFigure({ asset: picked.id }, place) === false) return
        focusEditor()
      }
    } finally {
      editor.releaseFigurePlace(place)
    }
  }

  /** 画面に Action の `canRun` と `pressed` を取り直させる（`AppState.editor`） */
  const bumpEditorRevision = (): void => {
    background.editorChanged()
    // 式の削除・Undo・Redo・開く・新規で対象が無くなったら、編集を閉じる。失効は transaction の中で決まるので、ここで遅れずに分かる
    const { mathEditing, rawTypstEditing, figureEditing } = store.getSnapshot()
    if (mathEditing !== null && mountedEditor?.hasMath(mathEditing.target) !== true) closeMathEditing()
    if (rawTypstEditing !== null && mountedEditor?.hasRawTypst(rawTypstEditing.target) !== true) {
      closeRawTypstEditing()
    }
    if (figureEditing !== null && mountedEditor?.hasFigure(figureEditing.target) !== true) closeFigureEditing()
    const current = store.getSnapshot()
    store.setState({ ...current, editor: { ...current.editor, revision: current.editor.revision + 1 } })
  }

  /**
   * 編集の command を実行し、エディタにフォーカスを戻す。ツールバー・ダイアログ・ショートカットから実行した後に、続けて打てるようにする
   */
  const runEditorCommand = (command: EditorCommand): Promise<void> => {
    mountedEditor?.runCommand(command)
    focusEditor()
    return Promise.resolve()
  }

  /** 引数の無い編集の Action。エディタが未マウントなら実行できない。実行できない command は何もしない（editor-core が判定する） */
  const editorCommand = (
    command: Extract<EditorCommand, string>,
  ): {
    canRun: () => boolean
    pressed: () => boolean | undefined
    execute: () => Promise<void>
  } => ({
    // 数式や RawTypst の編集中は、選択したブロックに編集の command を当てて編集中の値を失わないようにする
    canRun: () => !hasInlineEditing() && (mountedEditor?.canRunCommand(command) ?? false),
    pressed: () => mountedEditor?.commandPressed(command),
    execute: () => runEditorCommand(command),
  })

  /**
   * Undo。数式・RawTypst・図の編集中なら、先に確定してから戻す。編集していれば確定の段だけが戻り（Redo で入力を取り戻せる）、
   * 編集して元の値と同じになり確定の段が作られなかった場合は、前の無関係な段を戻さず編集を閉じるだけにする（#295）。
   * 編集していなければ文書を変えずに閉じてから、前の段に戻る（04 §4.4）。図の幅に誤りがあれば確定できないので、実行できない
   */
  const undoAction = {
    canRun: (): boolean => {
      const { rawTypstEditing, figureEditing } = store.getSnapshot()
      return (
        rawTypstEditing?.isComposing !== true &&
        (figureEditing === null || canCommitFigureEditing(figureEditing)) &&
        !isMathCommitting() &&
        ((mountedEditor?.canRunCommand('undo') ?? false) ||
          ((hasUncommittedMathChange() || hasUncommittedRawTypstChange() || hasUncommittedFigureChange()) &&
            mountedEditor?.isComposing() === false))
      )
    },
    execute: (): Promise<void> => {
      const mathOutcome = commitMathEditing()
      if (mathOutcome === 'blocked') return Promise.resolve()
      if (mathOutcome === 'unchanged') {
        focusEditor()
        return Promise.resolve()
      }
      if (!commitRawTypstEditing() || !commitFigureEditing()) return Promise.resolve()
      return runEditorCommand('undo')
    },
  }

  /**
   * Redo。確定で文書が変わる未確定の編集や数式欄の IME 変換中があると実行できない
   * （確定すると Redo の履歴が消え、取り消すと入力や変換中の文字列を失うため）。
   * 文書が変わらず変換中でもない状態なら、閉じてから進む（文書が替わると対象が無くなる）
   */
  const redoAction = {
    canRun: (): boolean => {
      const { mathEditing } = store.getSnapshot()
      return (
        mathEditing?.isComposing !== true &&
        !hasUncommittedMathChange() &&
        !hasUncommittedRawTypstChange() &&
        !hasUncommittedFigureChange() &&
        !isMathCommitting() &&
        (mountedEditor?.canRunCommand('redo') ?? false)
      )
    },
    execute: (): Promise<void> => {
      closeActiveEditing()
      return runEditorCommand('redo')
    },
  }

  const mountEditor: AppApi['mountEditor'] = (element, isMenuOpen) => {
    cancelStartupFocus?.()
    // 式の対象はエディタごとの値なので、取り付け直す前に編集を閉じる
    closeActiveEditing()
    mountedEditor?.destroy()
    const editor = mountStructuredEditor(element, docStore, {
      showEditingMarks: store.getSnapshot().editor.showEditingMarks,
      onEditorChange: bumpEditorRevision,
      onMathOpen: handleMathOpen,
      onRawTypstOpen: handleRawTypstOpen,
      onFigureOpen: handleFigureOpen,
      // 画像を使えない環境（Web）では、画像の貼り付けを扱わない（文字・HTML の貼り付けのまま）
      ...(platform.capabilities.images
        ? {
            onImageFiles: (request: ImageFilesRequest) => {
              void insertImageFiles(request)
            },
          }
        : {}),
      onTableChangeRejected: (reason) => {
        const kind = reason === 'nested-table' ? 'tableInCell' : 'tableRepairTooLarge'
        notify({ id: ++notificationId, severity: 'warning', kind })
      },
      renderMath: math.render,
      assetUrls,
      ...(figureLabels === undefined ? {} : { figureLabels }),
    })
    mountedEditor = editor
    isEditorMenuOpen = isMenuOpen
    bumpEditorRevision()
    if (isStartupFocusPending) {
      isStartupFocusPending = false
      const document = element.ownerDocument
      const window = document.defaultView
      const hasOtherFocus = (): boolean => {
        const active = document.activeElement
        return (
          active !== null &&
          active !== document.body &&
          active !== document.documentElement &&
          !element.contains(active)
        )
      }
      let isCancelled = hasOtherFocus()
      const onFocus = (): void => {
        if (hasOtherFocus()) isCancelled = true
      }
      const onBlur = (): void => {
        isCancelled = true
      }
      const cleanup = (): void => {
        document.removeEventListener('focusin', onFocus)
        window?.removeEventListener('blur', onBlur)
        cancelStartupFocus = undefined
      }
      document.addEventListener('focusin', onFocus)
      window?.addEventListener('blur', onBlur)
      cancelStartupFocus = () => {
        isCancelled = true
        cleanup()
      }
      // 画面の取り付けが終わってから 1 回だけ行う。待つ間に別の操作対象を選んだら、body に戻っても奪わない。
      queueMicrotask(() => {
        cleanup()
        if (
          !isCancelled &&
          !hasOtherFocus() &&
          mountedEditor === editor &&
          element.isConnected &&
          docStore.getSnapshot().document === initialDocument &&
          store.getSnapshot().dialog === null
        ) {
          focusEditor()
        }
      })
    }
    return () => {
      // 後から別の要素に取り付けたエディタは、前の取り外しの関数では外さない
      if (mountedEditor === editor) {
        cancelStartupFocus?.()
        closeActiveEditing()
        mountedEditor = undefined
        isEditorMenuOpen = undefined
        editor.destroy()
        bumpEditorRevision()
      }
    }
  }

  const setDialog = (dialog: DialogId | null): void => {
    const current = store.getSnapshot()
    const documentSettingsMismatch = dialog === 'documentSettingsMismatch' ? current.documentSettingsMismatch : []
    const unusedImages = dialog === 'removeUnusedImages' ? current.unusedImages : null
    const sameNamePdfConflict = dialog === 'sameNamePdfConflict' ? current.sameNamePdfConflict : null
    // 同じ名前の PDF の確認を閉じた・ほかのダイアログに替えたら、待っている PDF も捨てる（画面の状態と合わせる）
    if (dialog !== 'sameNamePdfConflict') pendingSameNamePdf = null
    store.setState({
      ...current,
      dialog,
      documentSettingsMismatch,
      unusedImages,
      sameNamePdfConflict,
      commandPaletteOpen: false,
    })
    if (dialog === null && isMismatchOfferPending) {
      isMismatchOfferPending = false
      offerDocumentSettingsMismatch()
    }
  }

  /** 開いた文書の設定が、既定と違う項目を持つならダイアログを 1 つ出す（ADR-0011）。何も開いていないときだけ */
  const offerDocumentSettingsMismatch = (): void => {
    const current = store.getSnapshot()
    if (current.dialog !== null) {
      isMismatchOfferPending = true
      return
    }
    const items = differingDocumentSettingsItems(
      docStore.getSnapshot().document.settings,
      validAppDocumentSettings(current.settings),
      dialogItemsOf(current.settings),
    )
    if (items.length === 0) return
    store.setState({
      ...current,
      dialog: 'documentSettingsMismatch',
      documentSettingsMismatch: items,
      commandPaletteOpen: false,
    })
  }

  const setPdfExport = (pdfExport: PdfExportState): void => {
    store.setState({ ...store.getSnapshot(), pdfExport })
  }

  const renderPdf = async (
    document: TepstDocument,
    assets: AssetStoreHandle | null,
    generation: number,
  ): Promise<Uint8Array<ArrayBuffer>> => {
    // 出力前の check はキューの外で必ず受け取り、裏の組版の世代を進めない（03 §3）。
    // 別セッションなので、編集中の文書や裏の組版の結果とも混ざらない。
    // 文書の置き場があれば、その画像を読む（iwnevaf 決定 / 2026-11-18 / #268、2026-12-01 / #486）
    const session = await engine.open(assets === null ? {} : { assets })
    try {
      const result = await session.check(document, { generation: 0 })
      if (generation === pdfDocumentGeneration) {
        store.setState({ ...store.getSnapshot(), pdfDiagnostics: result.diagnostics })
      }
      // 画像が無いときも、check の診断（図のブロックを指す）を残して COMPILE にする
      if (result.pageCount === undefined) throw Object.assign(new Error('組版に失敗しました'), { code: 'COMPILE' })
      return await session.exportPdf(document)
    } finally {
      await session.close()
    }
  }

  /** PDF の出力を始めたことを画面に出す。前の出力の通知を消す。組版し直すときは、前の診断も消す */
  const beginPdfExport = (shouldResetDiagnostics: boolean): number => {
    const current = store.getSnapshot()
    store.setState({
      ...current,
      pdfExport: { status: 'running' },
      pdfDiagnostics: shouldResetDiagnostics ? null : current.pdfDiagnostics,
      notifications: current.notifications.filter(
        (item) =>
          item.kind !== 'pdfSaved' &&
          item.kind !== 'sameNamePdfNotWritten' &&
          !(item.kind === 'operationFailed' && item.operation === 'exportPdf'),
      ),
    })
    return pdfDocumentGeneration
  }

  /** ダイアログで名前を決めて PDF を書く。キャンセルなら `cancelled` */
  const savePdfAs = async (data: Uint8Array<ArrayBuffer>, suggestedName: string): Promise<PdfWriteResult> => {
    const saved = await platform.saveBinary(data, suggestedName, PDF_FILE_FILTERS)
    return saved === null ? { status: 'cancelled' } : { status: 'written', name: saved.name }
  }

  /**
   * 同じ名前の PDF が別の文書のものだったので、「上書き / 別名で出力 / キャンセル」の確認を出す（#556）。
   * 出力を待つ間にほかのダイアログ・コマンドパレット・エディタのメニュー・編集部品が開いた・IME の変換が始まったときは、
   * 確認でそれを奪わず、書かなかったことを通知する（`focusEditor` がフォーカスを奪わない条件と同じ）
   */
  const offerSameNamePdfConflict = (
    conflict: Extract<PdfWriteResult, { status: 'conflict' }>,
    generation: number,
  ): void => {
    const current = store.getSnapshot()
    if (
      current.dialog !== null ||
      current.commandPaletteOpen ||
      isEditorMenuOpen?.() === true ||
      hasInlineEditing() ||
      isEditorComposing()
    ) {
      store.setState({ ...current, pdfExport: { status: 'idle' } })
      notify({ id: ++notificationId, severity: 'warning', kind: 'sameNamePdfNotWritten', fileName: conflict.name })
      return
    }
    pendingSameNamePdf = { file: conflict.file, name: conflict.name, data: conflict.data, generation }
    store.setState({
      ...current,
      pdfExport: { status: 'idle' },
      dialog: 'sameNamePdfConflict',
      sameNamePdfConflict: { fileName: conflict.name },
      documentSettingsMismatch: [],
      unusedImages: null,
      commandPaletteOpen: false,
    })
  }

  /**
   * PDF を書き、結果を画面に出す。`write` を待つ間に文書が替わった（開く・新規）ら、結果も失敗も出さない。
   * 呼ぶ前に `isPdfBusy` を立て、`beginPdfExport` で世代を取っておく
   */
  const runPdfWrite = async (generation: number, write: () => Promise<PdfWriteResult>): Promise<void> => {
    try {
      const result = await write()
      if (generation !== pdfDocumentGeneration) return
      if (result.status === 'conflict') {
        offerSameNamePdfConflict(result, generation)
        return
      }
      setPdfExport(result.status === 'cancelled' ? { status: 'idle' } : { status: 'succeeded', fileName: result.name })
      if (result.status === 'written') {
        notify({ id: ++notificationId, severity: 'info', kind: 'pdfSaved', fileName: result.name })
      }
    } catch (error: unknown) {
      if (generation === pdfDocumentGeneration) {
        const errorCode = toErrorCode(error)
        setPdfExport({ status: 'failed', errorCode })
        if (errorCode !== 'COMPILE') notifyFailure('exportPdf', errorCode)
      }
    } finally {
      isPdfBusy = false
      setPdfExport(store.getSnapshot().pdfExport)
    }
  }

  /**
   * 編集中の文書を PDF にして保存する。
   * 待っている編集を `flush()` で入れ、保存と同じ正規形（`toSavedDocument`。空の文字ブロックを落とす）を出力する。
   * 文書は最初の await の前に取り出すので、出力を待つ間の編集や「開く」「新規」は、出力する内容を変えない。
   * DocStore に書き戻さない（`markSaved` しない）ので、ファイルの Action とは直列にしない。
   *
   * `isSameName` なら、開いている `.tepst` と同じフォルダに、拡張子を `.pdf` に替えた名前で書く（F-25。#556）。
   * 文書にまだファイルが無ければ、ダイアログで名前を決める（`isSameName` でないときと同じ）。
   * 同じ名前の PDF が別の文書のものなら、書かずに確認を出す（`offerSameNamePdfConflict`）。
   *
   * 同じ文書の PDF かは、PDF に入る永続 ID（`meta.docId` から作る。03 §3.4）で見分けるので、`saveSameNamePdf` には
   * `docId` のある文書から出力した PDF だけを渡す（03 §5。守るのはこの呼び出し側）。新規・開くでは必ず振られる（#554）が、
   * 無い文書は、別の文書の PDF を黙って上書きしないよう、同じ名前では書かずにダイアログで名前を決める
   */
  const exportPdf = async (isSameName: boolean): Promise<void> => {
    // 確定できない（エディタの IME の変換中）ときは出力しない。`canRun` が変換中を除くので、ふつうは来ない
    if (!commitActiveEditing()) return
    isPdfBusy = true
    docStore.flush()
    const snapshot = docStore.getSnapshot()
    const document = toSavedDocument(snapshot.document)
    // 書き先は出力を始めたときの文書のファイルにする。出力を待つ間に名前を付けて保存しても、替えない
    const hasDocId = document.meta.docId !== undefined && document.meta.docId !== ''
    const file = isSameName && platform.capabilities.sameNamePdf && hasDocId ? snapshot.file : null
    const generation = beginPdfExport(true)
    await runPdfWrite(generation, async () => {
      const data = await renderPdf(document, snapshot.assets, generation)
      if (generation !== pdfDocumentGeneration) return { status: 'cancelled' }
      if (file === null) return savePdfAs(data, PDF_FILE_NAME)
      const result = await platform.saveSameNamePdf(file, data, false)
      return result.status === 'written' ? result : { status: 'conflict', name: result.name, file, data }
    })
  }

  /**
   * 同じ名前の PDF の確認（#556）で選んだ操作を行う。上書き（`isOverwrite`）では、確かめずに書き、その PDF に
   * この文書の永続 ID が入るので、次からは確認が出ない。別名では、ダイアログで名前を決めて書く（キャンセルなら何もしない）
   */
  const resolveSameNamePdfConflict = async (isOverwrite: boolean): Promise<void> => {
    const pending = pendingSameNamePdf
    pendingSameNamePdf = null
    setDialog(null)
    focusEditor()
    // 確認の間に文書が替わった（開く・新規）ら、前の文書の PDF は書かない
    if (pending === null || pending.generation !== pdfDocumentGeneration) return
    isPdfBusy = true
    const generation = beginPdfExport(false)
    await runPdfWrite(generation, async () => {
      if (!isOverwrite) return savePdfAs(pending.data, pending.name)
      const result = await platform.saveSameNamePdf(pending.file, pending.data, true)
      // 上書きを指定したので衝突は返らないはず。返ったら Platform の誤り
      if (result.status !== 'written') {
        throw Object.assign(new Error('上書きを指定したのに衝突が返りました'), { code: 'INTERNAL' })
      }
      return result
    })
  }

  const shortcuts = resolveShortcutBindings(platform.kind)
  const shortcutsById = new Map<ActionId, ResolvedShortcut>(shortcuts.map((entry) => [entry.actionId, entry]))

  const actions: ActionTable = {
    'file.new': {
      labelKey: 'menu.file.new',
      canRun: () => !isFileBusy && store.getSnapshot().dialog === null,
      execute: () => requestReplace('new'),
    },
    'file.open': {
      labelKey: 'menu.file.open',
      canRun: () => platform.capabilities.documentFiles && !isFileBusy && store.getSnapshot().dialog === null,
      execute: () => requestReplace('open'),
    },
    'file.openRecent': {
      labelKey: 'menu.file.openRecent',
      canRun: () => platform.capabilities.documentFiles && !isFileBusy && store.getSnapshot().dialog === null,
      execute: (id) => requestOpenRecent(id),
    },
    'file.save': {
      labelKey: 'menu.file.save',
      canRun: () => platform.capabilities.documentFiles && !isFileBusy && store.getSnapshot().dialog === null,
      execute: () => save(false),
    },
    'file.saveAs': {
      labelKey: 'menu.file.saveAs',
      canRun: () => platform.capabilities.documentFiles && !isFileBusy && store.getSnapshot().dialog === null,
      execute: () => save(true),
    },
    'file.close': {
      labelKey: 'menu.file.close',
      canRun: () => !isFileBusy && store.getSnapshot().dialog === null,
      execute: async () => {
        if (platform.kind === 'web') {
          await requestReplace('closeDocument')
          return
        }
        try {
          await platform.requestClose()
        } catch {
          // ウィンドウを閉じる要求の失敗は無視する
        }
      },
    },
    'file.confirmDiscard': {
      labelKey: 'menu.file.confirmDiscard',
      canRun: () => pendingDiscard !== null && !isFileBusy,
      execute: async () => {
        const operation = pendingDiscard
        pendingDiscard = null
        if (operation === 'close') {
          const resolve = pendingCloseResolve
          while (settingsWrite !== null) await settingsWrite
          // 保存を待つ間に確認を取り消した場合は閉じない。
          if (pendingCloseResolve !== resolve) return
          setDialog(null)
          resolvePendingClose(true)
          return
        }
        setDialog(null)
        if (operation === 'opened') {
          const pending = pendingOpened
          pendingOpened = null
          if (pending !== null) {
            loadOpened(pending.opened, pending.shouldKeepOpenFailure)
            void refreshRecentFiles()
          }
        }
        if (operation === 'new' || operation === 'closeDocument') await doNew()
        if (operation === 'open') await doOpen(docStore.getSnapshot().document)
        if (operation === 'openRecent') {
          const id = pendingRecentId
          pendingRecentId = null
          if (id !== null) await doOpenRecent(id, docStore.getSnapshot().document)
        }
        focusEditor()
      },
    },
    'file.removeUnusedImages': {
      labelKey: 'menu.file.removeUnusedImages',
      canRun: () =>
        platform.capabilities.images &&
        platform.capabilities.documentFiles &&
        docStore.getSnapshot().assets !== null &&
        !isFileBusy &&
        store.getSnapshot().dialog === null &&
        !hasInlineEditing() &&
        mountedEditor?.isComposing() !== true,
      execute: searchUnusedImages,
    },
    'file.confirmRemoveUnusedImages': {
      labelKey: 'menu.file.confirmRemoveUnusedImages',
      canRun: () => pendingUnusedImages !== null && !isFileBusy,
      execute: confirmRemoveUnusedImages,
    },
    'notification.dismiss': {
      labelKey: 'notification.dismiss',
      canRun: () => store.getSnapshot().notifications.length > 0,
      execute: (id) => {
        const current = store.getSnapshot()
        store.setState({
          ...current,
          notifications: current.notifications.filter((notification) => notification.id !== id),
        })
        return Promise.resolve()
      },
    },
    'file.exportPdf': {
      labelKey: 'menu.file.exportPdf',
      canRun: () => !isPdfBusy && mountedEditor?.isComposing() !== true,
      execute: () => exportPdf(false),
    },
    'file.exportSameNamePdf': {
      labelKey: 'menu.file.exportSameNamePdf',
      // 衝突したら確認のダイアログを出すので、ほかのダイアログが開いている間は始めない
      canRun: () =>
        platform.capabilities.sameNamePdf &&
        !isPdfBusy &&
        store.getSnapshot().dialog === null &&
        mountedEditor?.isComposing() !== true,
      execute: () => exportPdf(true),
    },
    'file.overwriteSameNamePdf': {
      labelKey: 'menu.file.overwriteSameNamePdf',
      canRun: () => pendingSameNamePdf !== null && !isPdfBusy,
      execute: () => resolveSameNamePdfConflict(true),
    },
    'file.exportConflictingPdfAs': {
      labelKey: 'menu.file.exportConflictingPdfAs',
      canRun: () => pendingSameNamePdf !== null && !isPdfBusy,
      execute: () => resolveSameNamePdfConflict(false),
    },
    'edit.undo': { labelKey: 'menu.edit.undo', ...undoAction },
    'edit.redo': { labelKey: 'menu.edit.redo', ...redoAction },
    'edit.toggleBold': { labelKey: 'menu.edit.toggleBold', ...editorCommand('toggleBold') },
    'edit.toggleItalic': { labelKey: 'menu.edit.toggleItalic', ...editorCommand('toggleItalic') },
    'edit.toggleUnderline': {
      labelKey: 'menu.edit.toggleUnderline',
      ...editorCommand('toggleUnderline'),
    },
    'edit.toggleStrike': {
      labelKey: 'menu.edit.toggleStrike',
      ...editorCommand('toggleStrike'),
    },
    'edit.toggleCode': { labelKey: 'menu.edit.toggleCode', ...editorCommand('toggleCode') },
    'edit.toggleBulletList': {
      labelKey: 'menu.edit.toggleBulletList',
      ...editorCommand('toggleBulletList'),
    },
    'edit.toggleOrderedList': {
      labelKey: 'menu.edit.toggleOrderedList',
      ...editorCommand('toggleOrderedList'),
    },
    'edit.toggleBlockquote': {
      labelKey: 'menu.edit.toggleBlockquote',
      ...editorCommand('toggleBlockquote'),
    },
    'edit.toggleTitle': {
      labelKey: 'menu.edit.toggleTitle',
      ...editorCommand('toggleTitle'),
    },
    'edit.toggleHeading1': {
      labelKey: 'menu.edit.toggleHeading1',
      ...editorCommand('toggleHeading1'),
    },
    'edit.toggleHeading2': {
      labelKey: 'menu.edit.toggleHeading2',
      ...editorCommand('toggleHeading2'),
    },
    'edit.toggleHeading3': {
      labelKey: 'menu.edit.toggleHeading3',
      ...editorCommand('toggleHeading3'),
    },
    'edit.setParagraph': { labelKey: 'menu.edit.setParagraph', ...editorCommand('setParagraph') },
    'edit.toggleCodeBlock': {
      labelKey: 'menu.edit.toggleCodeBlock',
      ...editorCommand('toggleCodeBlock'),
    },
    'edit.setHardBreak': {
      labelKey: 'menu.edit.setHardBreak',
      ...editorCommand('setHardBreak'),
    },
    'edit.setLink': {
      labelKey: 'menu.edit.setLink',
      // 範囲を選んでいるときだけ実行できる。URL は見ない。許さない URL なら何もしない（エラーにはしない。04 §4.2・#166）
      canRun: () => !hasInlineEditing() && (mountedEditor?.canRunCommand('setLink') ?? false),
      execute: (url) => runEditorCommand({ type: 'setLink', url }),
    },
    'edit.unsetLink': { labelKey: 'menu.edit.unsetLink', ...editorCommand('unsetLink') },
    'edit.insertHorizontalRule': {
      labelKey: 'menu.edit.insertHorizontalRule',
      ...editorCommand('insertHorizontalRule'),
    },
    'edit.insertPageBreak': {
      labelKey: 'menu.edit.insertPageBreak',
      ...editorCommand('insertPageBreak'),
    },
    'edit.openLinkDialog': {
      labelKey: 'menu.edit.openLinkDialog',
      // `edit.setLink` と同じく範囲を選んでいるときだけ開ける。URL はダイアログで入力し、確定で `edit.setLink` を実行する
      canRun: () =>
        store.getSnapshot().dialog === null &&
        !hasInlineEditing() &&
        (mountedEditor?.canRunCommand('setLink') ?? false),
      execute: () => {
        setDialog('link')
        return Promise.resolve()
      },
    },
    'edit.alignLeft': { labelKey: 'menu.edit.alignLeft', ...editorCommand('alignLeft') },
    'edit.alignCenter': { labelKey: 'menu.edit.alignCenter', ...editorCommand('alignCenter') },
    'edit.alignRight': { labelKey: 'menu.edit.alignRight', ...editorCommand('alignRight') },
    'edit.alignJustify': { labelKey: 'menu.edit.alignJustify', ...editorCommand('alignJustify') },
    'edit.alignDefault': { labelKey: 'menu.edit.alignDefault', ...editorCommand('alignDefault') },
    'format.openDocumentSettings': {
      labelKey: 'menu.format.openDocumentSettings',
      canRun: () => store.getSnapshot().dialog === null && !hasInlineEditing() && mountedEditor?.isComposing() !== true,
      execute: () => {
        setDialog('documentSettings')
        return Promise.resolve()
      },
    },
    'format.applyAppDocumentSettings': {
      labelKey: 'menu.format.applyAppDocumentSettings',
      canRun: () => store.getSnapshot().dialog === 'documentSettingsMismatch',
      execute: () => {
        const { settings, documentSettingsMismatch } = store.getSnapshot()
        docStore.flush()
        const current = docStore.getSnapshot().document
        const next = applyDocumentSettingsItems(
          current.settings,
          validAppDocumentSettings(settings),
          documentSettingsMismatch,
        )
        // 1 段の履歴として入れる（format.updateDocumentSettings と同じ）。文書は未保存になる
        if (!isSameDocumentSettings(current.settings, next)) {
          docStore.commit({ ...current, settings: next }, { isIsolated: true })
        }
        setDialog(null)
        return Promise.resolve()
      },
    },
    'format.updateDocumentSettings': {
      labelKey: 'menu.format.updateDocumentSettings',
      canRun: () => mountedEditor?.isComposing() !== true,
      execute: (nextSettings) => {
        if (!isValidDocumentSettings(nextSettings)) {
          return Promise.resolve()
        }
        docStore.flush()
        const current = docStore.getSnapshot().document
        if (isSameDocumentSettings(current.settings, nextSettings)) {
          return Promise.resolve()
        }
        docStore.commit({ ...current, settings: structuredClone(nextSettings) }, { isIsolated: true })
        return Promise.resolve()
      },
    },
    'insert.inlineMath': {
      labelKey: 'menu.insert.inlineMath',
      canRun: () => canInsertMath('insertMathInline'),
      execute: () => insertMath('insertMathInline'),
    },
    'insert.displayMath': {
      labelKey: 'menu.insert.displayMath',
      canRun: () => canInsertMath('insertMathDisplay'),
      execute: () => insertMath('insertMathDisplay'),
    },
    'insert.rawTypst': {
      labelKey: 'menu.insert.rawTypst',
      canRun: canInsertRawTypst,
      execute: insertRawTypst,
    },
    'insert.image': {
      labelKey: 'menu.insert.image',
      canRun: canInsertImage,
      execute: insertImage,
    },
    // 表の Action（04 §4.7.8）。どれも editor-core の command を呼び、`canRun`・`pressed` も command の結果である
    'insert.table': {
      labelKey: 'menu.insert.table',
      // 大きさは見ない（`edit.setLink` の URL と同じ。04 §4.7.6）
      canRun: () => !hasInlineEditing() && (mountedEditor?.canRunCommand('insertTable') ?? false),
      execute: (size) => runEditorCommand({ type: 'insertTable', ...size }),
    },
    'table.delete': { labelKey: 'menu.table.delete', ...editorCommand('deleteTable') },
    'table.addRowBefore': { labelKey: 'menu.table.addRowBefore', ...editorCommand('addRowBefore') },
    'table.addRowAfter': { labelKey: 'menu.table.addRowAfter', ...editorCommand('addRowAfter') },
    'table.addColumnBefore': { labelKey: 'menu.table.addColumnBefore', ...editorCommand('addColumnBefore') },
    'table.addColumnAfter': { labelKey: 'menu.table.addColumnAfter', ...editorCommand('addColumnAfter') },
    'table.deleteRow': { labelKey: 'menu.table.deleteRow', ...editorCommand('deleteRow') },
    'table.deleteColumn': { labelKey: 'menu.table.deleteColumn', ...editorCommand('deleteColumn') },
    'table.mergeCells': { labelKey: 'menu.table.mergeCells', ...editorCommand('mergeCells') },
    'table.splitCell': { labelKey: 'menu.table.splitCell', ...editorCommand('splitCell') },
    'table.toggleHeaderRow': { labelKey: 'menu.table.toggleHeaderRow', ...editorCommand('toggleHeaderRow') },
    'table.toggleHeaderColumn': { labelKey: 'menu.table.toggleHeaderColumn', ...editorCommand('toggleHeaderColumn') },
    'edit.toggleMathDisplay': {
      labelKey: 'menu.edit.toggleMathDisplay',
      ...editorCommand('toggleMathDisplay'),
    },
    'math.edit': {
      labelKey: 'menu.math.edit',
      canRun: () => store.getSnapshot().mathEditing !== null && !isMathCommitting(),
      execute: ({ src, syntax }, isComposing) => {
        const editing = store.getSnapshot().mathEditing
        // 部品は受け取った `syntax` をそのまま返すので、知らない値は来ない。来たら入力を受け付けない
        if (editing === null || !isMathSyntax(syntax)) return Promise.resolve()
        const value = { src, syntax }
        const preview = mathPreview.update(value, editing.mode, { isComposing })
        setMathEditing({ ...editing, value, isEdited: true, isComposing, preview })
        // 確定で句読点を移すかの判定を先に始めておく（変換中の値は確定しないので検査しない）
        if (!isComposing) mathChecks.request(committedValue(value), trailingPunctuation())
        return Promise.resolve()
      },
    },
    'math.openEditor': {
      labelKey: 'menu.math.openEditor',
      // 編集中は別の式へ移らない（式のクリックでは、確定してから移る。04 §4.4）
      canRun: () =>
        store.getSnapshot().dialog === null &&
        !hasInlineEditing() &&
        !isMathCommitting() &&
        mountedEditor?.canOpenSelectedMath() === true,
      execute: () => {
        mountedEditor?.openSelectedMath()
        return Promise.resolve()
      },
    },
    'math.commit': {
      labelKey: 'menu.math.commit',
      // エディタの IME の変換中は `updateMath` が文書を替えられないので、確定できない
      canRun: () =>
        store.getSnapshot().mathEditing !== null && !isMathCommitting() && mountedEditor?.isComposing() !== true,
      execute: commitMathEditingAfterCheck,
    },
    'math.cancel': {
      labelKey: 'menu.math.cancel',
      canRun: () => store.getSnapshot().mathEditing !== null && !isMathCommitting(),
      execute: () => {
        const target = store.getSnapshot().mathEditing?.target
        closeMathEditing()
        // 確定と同じく、式が選ばれたままなら後ろへ出る（続けて打った字で式を置き換えない。#639）
        if (target !== undefined) mountedEditor?.placeCaretAfterMath(target)
        focusEditor()
        return Promise.resolve()
      },
    },
    'rawTypst.edit': {
      labelKey: 'menu.rawTypst.edit',
      canRun: () => store.getSnapshot().rawTypstEditing !== null,
      execute: (src, isComposing) => {
        const editing = store.getSnapshot().rawTypstEditing
        if (editing === null) return Promise.resolve()
        setRawTypstEditing({ ...editing, src, isEdited: true, isComposing, diagnosticSelection: undefined })
        return Promise.resolve()
      },
    },
    'rawTypst.openEditor': {
      labelKey: 'menu.rawTypst.openEditor',
      canRun: () =>
        store.getSnapshot().dialog === null &&
        !hasInlineEditing() &&
        !isMathCommitting() &&
        mountedEditor?.canOpenSelectedRawTypst() === true,
      execute: () => {
        mountedEditor?.openSelectedRawTypst()
        return Promise.resolve()
      },
    },
    'rawTypst.openDiagnostic': {
      labelKey: 'menu.rawTypst.openDiagnostic',
      canRun: canNavigateTypesetting,
      execute: openRawTypstDiagnostic,
    },
    'rawTypst.commit': {
      labelKey: 'menu.rawTypst.commit',
      canRun: () => {
        const editing = store.getSnapshot().rawTypstEditing
        return editing !== null && !editing.isComposing && mountedEditor?.isComposing() !== true
      },
      execute: () => {
        if (commitRawTypstEditing()) focusEditor()
        return Promise.resolve()
      },
    },
    'rawTypst.cancel': {
      labelKey: 'menu.rawTypst.cancel',
      canRun: () => store.getSnapshot().rawTypstEditing !== null,
      execute: () => {
        closeRawTypstEditing()
        focusEditor()
        return Promise.resolve()
      },
    },
    'figure.openEditor': {
      labelKey: 'menu.figure.openEditor',
      canRun: () =>
        store.getSnapshot().dialog === null &&
        !hasInlineEditing() &&
        !isMathCommitting() &&
        !isEditorComposing() &&
        mountedEditor?.selectedFigure() !== undefined,
      execute: () => {
        const target = isEditorComposing() ? undefined : mountedEditor?.selectedFigure()
        // キャプションの中の選択から開いたときも、図そのものを選び、編集中の図に選択の枠を付けて見せる（04 §4.3.1）
        if (target !== undefined && mountedEditor?.selectFigure(target) === true) openFigureEditing(target)
        return Promise.resolve()
      },
    },
    'figure.edit': {
      labelKey: 'menu.figure.edit',
      canRun: () => store.getSnapshot().figureEditing !== null,
      execute: (patch, isComposing) => {
        const editing = store.getSnapshot().figureEditing
        if (editing === null) return Promise.resolve()
        const {
          widthMode = editing.value.widthMode,
          percent = editing.value.percent,
          align = editing.value.align,
        } = patch
        // 部品は選択肢の値をそのまま返すので、知らない値は来ない。来たら入力を受け付けない。
        // 開いたときの値を保つ指定（`kept`）は、開いたときがそうだったときだけ選べる
        if (
          !isFigureWidthMode(widthMode) ||
          !isFigureAlign(align) ||
          (widthMode === 'kept' && editing.initial.widthMode !== 'kept')
        ) {
          return Promise.resolve()
        }
        const value = { widthMode, percent, align }
        setFigureEditing({ ...editing, value, isEdited: true, isComposing, widthError: figureWidthError(value) })
        return Promise.resolve()
      },
    },
    'figure.commit': {
      labelKey: 'menu.figure.commit',
      canRun: () => {
        const editing = store.getSnapshot().figureEditing
        return editing !== null && canCommitFigureEditing(editing)
      },
      execute: () => {
        if (commitFigureEditing()) focusEditor()
        return Promise.resolve()
      },
    },
    'figure.cancel': {
      labelKey: 'menu.figure.cancel',
      canRun: () => store.getSnapshot().figureEditing !== null,
      execute: () => {
        closeFigureEditing()
        focusEditor()
        return Promise.resolve()
      },
    },
    'figure.addCaption': {
      labelKey: 'menu.figure.addCaption',
      // パネルを開いていれば、その図に足す（確定して閉じてから）。開いていなければ、選んでいる図に足す。
      // ほかの編集・ダイアログの間と、IME の変換中と、キャプションが既にある図ではできない
      canRun: () => {
        const { dialog, figureEditing, mathEditing, rawTypstEditing } = store.getSnapshot()
        if (dialog !== null || mathEditing !== null || rawTypstEditing !== null || isEditorComposing()) return false
        if (figureEditing !== null && !canCommitFigureEditing(figureEditing)) return false
        const target = figureEditing?.target ?? mountedEditor?.selectedFigure()
        const figure = target === undefined ? undefined : mountedEditor?.readFigure(target)
        return figure !== undefined && !figure.hasCaption
      },
      execute: () => {
        const editor = mountedEditor
        const target = store.getSnapshot().figureEditing?.target ?? editor?.selectedFigure()
        if (editor === undefined || target === undefined || editor.readFigure(target)?.hasCaption !== false) {
          return Promise.resolve()
        }
        if (!commitFigureEditing()) return Promise.resolve()
        // 確定で図の位置が変わっても、対象は editor-core が追う
        if (editor.addFigureCaption(target)) focusEditor()
        return Promise.resolve()
      },
    },
    'view.togglePreview': {
      labelKey: 'menu.view.togglePreview',
      canRun: () => true,
      pressed: () => store.getSnapshot().settings.viewMode === 'split',
      execute: () =>
        saveSettings({
          viewMode: store.getSnapshot().settings.viewMode === 'split' ? 'editor' : 'split',
        }),
    },
    'view.toggleEditingMarks': {
      labelKey: 'menu.view.toggleEditingMarks',
      canRun: () => mountedEditor?.isComposing() !== true,
      pressed: () => store.getSnapshot().editor.showEditingMarks,
      execute: () => {
        const current = store.getSnapshot()
        const shouldShowEditingMarks = !current.editor.showEditingMarks
        store.setState({ ...current, editor: { ...current.editor, showEditingMarks: shouldShowEditingMarks } })
        mountedEditor?.setEditingMarksVisible(shouldShowEditingMarks)
        return Promise.resolve()
      },
    },
    'view.zoomIn': {
      labelKey: 'menu.view.zoomIn',
      canRun: () => store.getSnapshot().settings.editorZoom < MAX_EDITOR_ZOOM || isEditorZoomSaveFailed,
      execute: () => {
        const current = store.getSnapshot().settings.editorZoom
        const editorZoom = Math.min(MAX_EDITOR_ZOOM, current + EDITOR_ZOOM_STEP)
        return editorZoom === current && !isEditorZoomSaveFailed
          ? Promise.resolve()
          : saveSettings({ editorZoom }, true)
      },
    },
    'view.zoomOut': {
      labelKey: 'menu.view.zoomOut',
      canRun: () => store.getSnapshot().settings.editorZoom > MIN_EDITOR_ZOOM || isEditorZoomSaveFailed,
      execute: () => {
        const current = store.getSnapshot().settings.editorZoom
        const editorZoom = Math.max(MIN_EDITOR_ZOOM, current - EDITOR_ZOOM_STEP)
        return editorZoom === current && !isEditorZoomSaveFailed
          ? Promise.resolve()
          : saveSettings({ editorZoom }, true)
      },
    },
    'view.zoomReset': {
      labelKey: 'menu.view.zoomReset',
      canRun: () => store.getSnapshot().settings.editorZoom !== DEFAULT_EDITOR_ZOOM || isEditorZoomSaveFailed,
      execute: () =>
        store.getSnapshot().settings.editorZoom === DEFAULT_EDITOR_ZOOM && !isEditorZoomSaveFailed
          ? Promise.resolve()
          : saveSettings({ editorZoom: DEFAULT_EDITOR_ZOOM }, true),
    },
    'view.openSettings': {
      labelKey: 'menu.view.openSettings',
      canRun: () =>
        !isFileBusy &&
        store.getSnapshot().dialog === null &&
        !hasInlineEditing() &&
        mountedEditor?.isComposing() !== true,
      execute: () => {
        setDialog('settings')
        return Promise.resolve()
      },
    },
    'view.updatePreferences': {
      labelKey: 'menu.view.updatePreferences',
      canRun: () => store.getSnapshot().dialog === 'settings',
      execute: (patch) => {
        const { defaultDocumentSettings, documentSettingsDialogItems } = patch
        if (
          (defaultDocumentSettings !== undefined || documentSettingsDialogItems !== undefined) &&
          !store.getSnapshot().isSettingsReady
        ) {
          return Promise.resolve()
        }
        if (
          defaultDocumentSettings !== undefined &&
          (!isDocumentSettingsShape(defaultDocumentSettings) || !isValidDocumentSettings(defaultDocumentSettings))
        ) {
          return Promise.resolve()
        }
        return saveSettings(structuredClone(patch), true)
      },
    },
    'view.setSplitRatio': {
      labelKey: 'menu.view.setSplitRatio',
      canRun: () => store.getSnapshot().settings.viewMode === 'split',
      execute: (ratio) => {
        if (!Number.isFinite(ratio)) return Promise.resolve()
        const splitRatio = Math.min(0.8, Math.max(0.2, ratio))
        if (splitRatio === store.getSnapshot().settings.splitRatio) return Promise.resolve()
        return saveSettings({ splitRatio })
      },
    },
    'view.openCommandPalette': {
      labelKey: 'menu.view.openCommandPalette',
      canRun: () =>
        store.getSnapshot().dialog === null &&
        !store.getSnapshot().commandPaletteOpen &&
        !hasInlineEditing() &&
        !isEditorComposing(),
      execute: () => {
        store.setState({ ...store.getSnapshot(), commandPaletteOpen: true })
        return Promise.resolve()
      },
    },
    'view.closeCommandPalette': {
      labelKey: 'menu.view.closeCommandPalette',
      canRun: () => store.getSnapshot().commandPaletteOpen,
      execute: () => {
        store.setState({ ...store.getSnapshot(), commandPaletteOpen: false })
        return Promise.resolve()
      },
    },
    'view.closeDialog': {
      labelKey: 'menu.view.closeDialog',
      canRun: () => store.getSnapshot().dialog !== null,
      execute: () => {
        pendingDiscard = null
        pendingOpened = null
        pendingRecentId = null
        pendingUnusedImages = null
        pendingSameNamePdf = null
        setDialog(null)
        resolvePendingClose(false)
        // ダイアログを開く前の選択範囲のまま、エディタで続けて打てるようにする
        focusEditor()
        return Promise.resolve()
      },
    },
    'view.setWindowTitle': {
      labelKey: 'menu.view.setWindowTitle',
      canRun: () => true,
      execute: async (title) => {
        try {
          await platform.setWindowTitle(title)
        } catch {
          // タイトル更新の失敗は編集を妨げない
        }
      },
    },
    'help.about': {
      labelKey: 'menu.help.about',
      canRun: () => store.getSnapshot().dialog === null && !hasInlineEditing() && mountedEditor?.isComposing() !== true,
      execute: () => {
        setDialog('about')
        return Promise.resolve()
      },
    },
  }

  const associatedFiles = platform.associatedFiles
  let hasAssociatedOpen = false
  let associatedOpened: OpenedFile | null = null
  let isAssociatedOpenScheduled = false

  // ファイル操作と確認ダイアログが終わってから、届いた順に処理する。
  // 読み込み中に数式や IME の入力が始まったときは、結果の反映も待つ。
  const scheduleAssociatedOpen = (): void => {
    if (isAssociatedOpenScheduled || isDisposed || (!hasAssociatedOpen && associatedOpened === null)) return
    isAssociatedOpenScheduled = true
    queueMicrotask(() => {
      isAssociatedOpenScheduled = false
      const { dialog, isSettingsReady } = store.getSnapshot()
      if (
        isDisposed ||
        !isSettingsReady ||
        isFileBusy ||
        isPdfBusy ||
        dialog !== null ||
        pendingCloseResolve !== null ||
        hasInlineEditing() ||
        isEditorComposing()
      )
        return
      if (associatedOpened !== null) {
        const opened = associatedOpened
        associatedOpened = null
        applyOpened(opened, undefined, true)
      } else if (hasAssociatedOpen && associatedFiles !== undefined) {
        hasAssociatedOpen = false
        void withFileOperation(async () => {
          try {
            associatedOpened = await associatedFiles.openNext()
          } catch (error: unknown) {
            if (!isDisposed) reportOpenFailure(error)
          }
        })
      }
    })
  }
  const unsubscribeAssociatedState = associatedFiles === undefined ? undefined : store.subscribe(scheduleAssociatedOpen)
  const unsubscribeAssociatedFiles = associatedFiles?.subscribe(() => {
    hasAssociatedOpen = true
    scheduleAssociatedOpen()
  })

  background.reset()

  const placeholderActions = options.placeholderActions ?? []
  const menu = buildMenu(placeholderActions)
  const actionByMenuId = new Map<string, MenuActionId>()
  const placeholderByMenuId = new Map<string, PlaceholderActionId>()
  for (const { type, id } of menu.flatMap(({ items }) => menuCommandItems(items))) {
    if (type === 'action') actionByMenuId.set(`${ACTION}${id}`, id)
    else placeholderByMenuId.set(`${PLACEHOLDER}${id}`, id)
  }
  const nativeMenu = platform.nativeMenu
  let lastNativeMenu: string | undefined
  /** 開発版だけの項目の処理の失敗を通知する。処理を待つ間に dispose されたら通知しない（ほかの通知と同じ） */
  const reportDevFailure = (error: unknown): void => {
    if (!isDisposed) notifyFailure('devAction', toErrorCode(error))
  }

  /** 開発版だけの項目の処理に渡すもの（04 §5.5）。本番版では項目が無いので使われない */
  const devActionContext: DevActionContext = {
    platformKind: platform.kind,
    appVersion: version,
    appBuildId: options.appBuildId,
    notify: (severity, text) => {
      if (!isDisposed) notify({ id: ++notificationId, severity, kind: 'devMessage', text })
    },
    pingEngine: async () => {
      const started = performance.now()
      const engineVersion = await engine.engineVersion()
      return { engineVersion, elapsedMs: performance.now() - started }
    },
  }

  const app: AppApi = {
    state: store,
    run: async (id, ...args) => {
      const action = actions[id]
      if (action.canRun()) {
        await action.execute(...args)
      }
    },
    describe: (id) => {
      const action = actions[id]
      const binding = shortcutsById.get(id)
      const isPressed = action.pressed?.()
      return {
        labelKey: action.labelKey,
        shortcut: binding?.shortcut,
        ...(binding?.shouldSuppressDefault === true ? { shouldSuppressShortcutDefault: true } : {}),
        canRun: action.canRun(),
        ...(isPressed === undefined ? {} : { pressed: isPressed }),
      }
    },
    canOpenTypesettingDiagnostic: (diagnostic) =>
      canNavigateTypesetting() && findTypesettingRawTypst(diagnostic) !== undefined,
    mountEditor,
    focusEditor,
    editorContextMenu: (point) => {
      const { commandPaletteOpen: isPaletteOpen, dialog } = store.getSnapshot()
      if (isPaletteOpen || dialog !== null || hasInlineEditing()) return undefined
      const context = mountedEditor?.getContext(point)
      return context === undefined
        ? undefined
        : buildEditorContextMenu(context, actions['edit.unsetLink'].canRun(), (id) => actions[id].canRun())
    },
    isEditorComposing,
    placeholderActions,
    runPlaceholder: async (id) => {
      const placeholder = placeholderActions.find((candidate) => candidate.id === id)
      if (placeholder === undefined || isDisposed) return
      if (placeholder.run === undefined) {
        notify({ id: ++notificationId, severity: 'warning', kind: 'notImplemented', label: placeholder.label })
        return
      }
      try {
        await placeholder.run(devActionContext)
      } catch (error) {
        reportDevFailure(error)
      }
    },
    menu,
    describeMenu: (translate) => describeMenu(menu, store.getSnapshot(), app.describe, translate),
    selectMenuItem: async (id) => {
      if (isDisposed) return
      const action = actionByMenuId.get(id)
      if (action !== undefined) {
        await app.run(action)
        return
      }
      const placeholder = placeholderByMenuId.get(id)
      if (placeholder !== undefined) {
        await app.runPlaceholder(placeholder)
        return
      }
      if (id.startsWith(RECENT) && id.length > RECENT.length) {
        const recentId = id.slice(RECENT.length)
        if (store.getSnapshot().recentFiles.some((file) => file.id === recentId)) {
          await app.run('file.openRecent', recentId)
        }
      }
    },
    updateEditorLabels: (translate) => {
      if (isDisposed) return
      figureLabels = { loading: translate('editor.figure.loading'), missing: translate('editor.figure.missing') }
      mountedEditor?.setFigureLabels(figureLabels)
    },
    updateNativeMenu: (translate) => {
      if (isDisposed || nativeMenu === undefined) return
      const menus = app.describeMenu(translate)
      // 値と並びの両方が同じなら、OS 側でメニューを作り直す必要はない。
      const serialized = JSON.stringify(menus)
      if (serialized === lastNativeMenu) return
      nativeMenu.setMenus(menus)
      lastNativeMenu = serialized
    },
    shortcuts,
    showsInScreenMenu: platform.kind === 'web' || placeholderActions.length > 0,
    appVersion: version,
    loadThirdPartyLicenses,
    dispose: async () => {
      isDisposed = true
      updateAbort.abort()
      mathPreview.stop()
      unsubscribeBeforeClose()
      unsubscribeAssociatedState?.()
      unsubscribeAssociatedFiles?.()
      try {
        unsubscribeNativeMenu?.()
      } catch {
        // シェルで解除に失敗した場合も、残りの後処理を続ける。選択通知は isDisposed で無視する。
      }
      resolvePendingClose(false)
      unsubscribeDocument()
      const editor = mountedEditor
      mountedEditor = undefined
      isEditorMenuOpen = undefined
      editor?.destroy()
      assetUrls.dispose()
      await Promise.all([background.dispose(), math.close(), settingsWrite])
    },
  }
  const unsubscribeNativeMenu = nativeMenu?.subscribe((id) => {
    if (lastNativeMenu !== undefined) void app.selectMenuItem(id)
  })
  void checkSandbox()
  void checkForAppUpdate()
  return app
}
