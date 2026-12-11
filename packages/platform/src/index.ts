// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#17)

/**
 * @tepst/platform の入口。
 * PlatformApi・EngineApi と共通の型（型と小さなユーティリティだけを置く）
 */
export { findAppUpdate } from './app-updates'
export { ERROR_CODES, isErrorCode, isTepstError, toTepstError, type ErrorCode, type TepstError } from './errors'
export {
  createEngine,
  type EngineApi,
  type EngineInit,
  type EngineSession,
  type EngineTransport,
  type MathRenderer,
} from './engine'
export { createDefaultDocument, DEFAULT_DOCUMENT_SETTINGS } from './default-document'
export { isDocumentSettingsShape } from './document-settings-guard'
export {
  ASSET_IMAGE_TYPES,
  DEFAULT_APP_SETTINGS,
  DEFAULT_DOCUMENT_SETTINGS_DIALOG_ITEMS,
  DEFAULT_EDITOR_ZOOM,
  EDITOR_ZOOM_STEP,
  MAX_EDITOR_ZOOM,
  MIN_EDITOR_ZOOM,
  isAssetImageMaxEdge,
  isAssetImageType,
  normalizeEditorZoom,
  type AppLocale,
  type AppSettings,
  type AppTheme,
  type AssetImage,
  type AssetImageType,
  type AssetStoreHandle,
  type DefaultMathSyntax,
  type DocumentFile,
  type FileFilter,
  type FileHandle,
  type NativeMenu,
  type NativeMenuEntry,
  type OpenedFile,
  type PickedAsset,
  type PlatformApi,
  type PlatformCapabilities,
  type PlatformKind,
  type RecentFile,
  type SameNamePdfResult,
  type StoredAsset,
  type Unsubscribe,
  type ViewMode,
} from './platform'
export type { BlockNode } from './generated/BlockNode'
export type { BlockquoteBlock } from './generated/BlockquoteBlock'
export type { CanonicalMatch } from './generated/CanonicalMatch'
export type { CheckOptions } from './generated/CheckOptions'
export type { CheckResult } from './generated/CheckResult'
export type { CodeBlockNode } from './generated/CodeBlockNode'
export type { Diagnostic } from './generated/Diagnostic'
export type { DiagnosticSeverity } from './generated/DiagnosticSeverity'
export type { DocumentFormat } from './generated/DocumentFormat'
export type { DocumentMeta } from './generated/DocumentMeta'
export type { DocumentSettings } from './generated/DocumentSettings'
export type { EngineVersion } from './generated/EngineVersion'
export type { ErrorDetail } from './generated/ErrorDetail'
export type { ErrorPayload } from './generated/ErrorPayload'
export type { ExternalToolSigns } from './generated/ExternalToolSigns'
export type { FigureAlign } from './generated/FigureAlign'
export type { FigureBlock } from './generated/FigureBlock'
export type { HeadingBlock } from './generated/HeadingBlock'
export type { HeadingSettings } from './generated/HeadingSettings'
export type { InlineNode } from './generated/InlineNode'
export type { ListBlock } from './generated/ListBlock'
export type { ListItem } from './generated/ListItem'
export type { MathCheckRequest } from './generated/MathCheckRequest'
export type { MathCheckResult } from './generated/MathCheckResult'
export type { MathErrorCode } from './generated/MathErrorCode'
export type { MathMode } from './generated/MathMode'
export type { MathRenderRequest } from './generated/MathRenderRequest'
export type { MathRenderResult } from './generated/MathRenderResult'
export type { MathSettings } from './generated/MathSettings'
export type { MathStyle } from './generated/MathStyle'
export type { MathSyntax } from './generated/MathSyntax'
export type { OpenedDocument } from './generated/OpenedDocument'
export type { PageMargin } from './generated/PageMargin'
export type { PageOrientation } from './generated/PageOrientation'
export type { PageOut } from './generated/PageOut'
export type { PageSettings } from './generated/PageSettings'
export type { ParagraphAlign } from './generated/ParagraphAlign'
export type { ParagraphBlock } from './generated/ParagraphBlock'
export type { PluginBlockNode } from './generated/PluginBlockNode'
export type { PluginInlineNode } from './generated/PluginInlineNode'
export type { PluginRef } from './generated/PluginRef'
export type { PdfOptions } from './generated/PdfOptions'
export type { PreviewOptions } from './generated/PreviewOptions'
export type { PreviewResult } from './generated/PreviewResult'
export type { RawTypstBlock } from './generated/RawTypstBlock'
export type { TableBlock } from './generated/TableBlock'
export type { TableCell } from './generated/TableCell'
export type { TableRow } from './generated/TableRow'
export type { TepstDocument } from './generated/TepstDocument'
export type { TextMark } from './generated/TextMark'
export type { TextSettings } from './generated/TextSettings'
