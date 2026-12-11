// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#17)

/**
 * @tepst/app-core の入口。
 * AppApi の実装: アプリ全体の状態と Action（UI フレームワーク・部品ライブラリに依存しない。ADR-0007）
 */
export { resolveShortcutBindings, SHORTCUT_DEFINITIONS } from './shortcuts'
export type { ResolvedShortcut, ShortcutAlias, ShortcutDefinition, ShortcutScope } from './shortcuts'
export { ACTION_IDS, PALETTE_ACTION_IDS } from './action'
export type { ActionArgs, ActionArgsById, ActionId, ActionInfo } from './action'
export { createAppApi } from './app-api'
export type { AppApi, AppApiOptions } from './app-api'
export type { EditorContextMenu } from './editor-context-menu'
export type { AppLicenseInfo, LicenseEntry, ThirdPartyLicenses } from './licenses'
export { menuActionIds } from './menu'
export type { Menu, MenuActionId, MenuItem, MenuLabel } from './menu'
export type { MenuSlotId, PlaceholderAction, PlaceholderActionId, PlaceholderMenuPlacement } from './placeholder-action'
export type {
  AppNotification,
  AppState,
  DialogId,
  DocumentState,
  EditorViewState,
  FigureEditingState,
  MathEditingState,
  MathEditingValue,
  MathPreviewState,
  PdfExportState,
  PreviewPage,
  RawTypstEditingState,
  SameNamePdfConflict,
  TypesettingState,
  UnusedImagesSummary,
} from './app-state'
export {
  BUNDLED_CJK_FONTS,
  BUNDLED_LATIN_FONTS,
  COMMON_PAPER_SIZES,
  DOCUMENT_LANGS,
  DOCUMENT_SETTINGS_ITEM_PATHS,
  HEADING_NUMBERING_PRESETS,
  MATH_TRAILING_PUNCTUATION_OPTIONS,
  isSameDocumentSettings,
  isValidColumns,
  isValidDocumentSettings,
  isValidFirstLineIndent,
  isValidHeadingNumbering,
  isValidLang,
  isValidLeading,
  isValidMargin,
  isValidPaper,
  isValidTextSize,
  isValidTrailingPunctuation,
  joinTextFonts,
  splitTextFonts,
} from './document-settings'
export type { ReadableStore, Unsubscribe } from './store'
// 編集中の数式・RawTypst ブロックの対象。packages/app は @tepst/editor-core を import できないので、ここから公開する（中身は見ない）
export type { FigureTarget, MathTarget, RawTypstTarget } from '@tepst/editor-core'
export { MAX_FIGURE_WIDTH_PERCENT } from './figure-editing'
export type { FigureEditingValue, FigureWidthError, FigureWidthMode } from './figure-editing'
// AppState が持つエラーコード・設定・最近使ったファイル・数式の型。packages/app は @tepst/platform を import できないので、ここから公開する
export type {
  AppSettings,
  Diagnostic,
  DocumentSettings,
  ErrorCode,
  HeadingSettings,
  MathMode,
  MathSettings,
  MathSyntax,
  NativeMenuEntry,
  PageMargin,
  PageOrientation,
  PageSettings,
  RecentFile,
  TextSettings,
} from '@tepst/platform'
