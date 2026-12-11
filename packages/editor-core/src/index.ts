// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#17)

/**
 * @tepst/editor-core の入口。
 * 文書状態ストア・Tiptap アダプタ・Tiptap の command（UI フレームワークに依存しない）
 */
export { isBlock, isInline } from './ast-nodes'
export type { AssetUrlLease, AssetUrlSource } from './asset-urls'
export type { BlockOf, GuardedBlockType, InlineOf, KnownInlineType } from './ast-nodes'
export { createBlockId } from './block-id'
export { createDocStore, toSavedDocument } from './doc-store'
export type { CommitOptions, DocState, DocStore, DocStoreOptions, EditorSelection, Unsubscribe } from './doc-store'
export { toMathStyle } from './math-editing'
export { splitTrailingPunctuation } from './math-punctuation'
export type { MathUpdateOptions } from './math-punctuation'
export { mountStructuredEditor } from './structured-editor'
export type { EditorCommand, EditorCommandName } from './editor-commands'
export type {
  MathInsertCommand,
  MathInsertCommandName,
  MathOpenRequest,
  MathTarget,
  MathUpdateResult,
  MathValue,
} from './math-editing'
export type { RawTypstOpenRequest, RawTypstTarget } from './raw-typst-editing'
export type {
  FigureInsertion,
  FigurePlace,
  FigureTarget,
  FigureUpdate,
  FigureValue,
  ImageFilesRequest,
} from './figure-editing'
export type { FigureLabels } from './tiptap-figure'
export type { EditorContext, EditorContextPoint } from './editor-context'
export type { StructuredEditor, StructuredEditorOptions } from './structured-editor'
export type { CreateBlockId } from './tiptap-adapter'
