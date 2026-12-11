// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#16)

//! Tepst のドキュメントモデル（独自 AST）。
//!
//! 文書の正本となる型・スキーマ版の管理・マイグレーション・共通のエラー型 `TepstError` を置く。
//! WASM 互換を保つ（`std::fs`・スレッド・ネットワーク・OS API を使わない）。

#![forbid(unsafe_code)]

mod block_id;
mod canonical;
mod document;
mod engine;
mod error;
mod migration;
mod node;
mod open;
// clippy の allow-expect-in-tests は `#[cfg(test)]` だけを見るので、条件を分けて書く
#[cfg(feature = "json-schema")]
#[cfg(test)]
mod schema_export;
mod settings;
#[cfg(all(test, feature = "ts-export"))]
mod ts_export;

pub use block_id::{IdSource, generate_block_id};
pub use canonical::{DocumentFormat, write_canonical};
pub use document::Document;
pub use engine::{
    CheckOptions, CheckResult, EngineVersion, MathCheckRequest, MathCheckResult, MathErrorCode,
    MathMode, MathRenderRequest, MathRenderResult, MathStyle, PageOut, PdfOptions, PreviewOptions,
    PreviewResult, load_options,
};
pub use error::{Diagnostic, DiagnosticSeverity, ErrorCode, ErrorDetail, ErrorPayload, TepstError};
pub use migration::{CURRENT_SCHEMA_VERSION, load};
pub use node::{
    BlockNode, BlockquoteBlock, CodeBlockNode, FigureAlign, FigureBlock, HeadingBlock, InlineNode,
    ListBlock, ListItem, MathSyntax, ParagraphAlign, ParagraphBlock, PluginBlockNode,
    PluginInlineNode, RawTypstBlock, TableBlock, TableCell, TableRow, TextMark, TitleBlock,
};
pub use open::{CanonicalMatch, ExternalToolSigns, OpenedDocument, open_document};
pub use settings::{
    DEFAULT_MATH_TRAILING_PUNCTUATION, DEFAULT_TEXT_FONTS, DocumentId, DocumentMeta,
    DocumentSettings, HeadingSettings, MathSettings, PageMargin, PageOrientation, PageSettings,
    PluginRef, TextSettings,
};
