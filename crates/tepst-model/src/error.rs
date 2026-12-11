// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#20)

//! 共通のエラー型（`docs/03_rust_engine.md` §4、`docs/10_conventions.md` §2.1・§4）。
//!
//! バリアント（文書形式・スキーマ版・コンパイル・アセット・パッケージ・入出力・内部エラー）と、
//! バインディングの境界で TS の `{ code, message, detail? }` に変換するための `ErrorPayload` を定義する。

use std::ops::Range;

use serde::Serialize;

/// 診断情報の深刻度。
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub enum DiagnosticSeverity {
    /// エラー（コンパイル失敗）。
    Error,
    /// 警告（組版自体は成功）。
    Warning,
}

/// コンパイルの診断情報（エラー・警告）。
///
/// 文書の診断（`preview`・`check`・`TepstError::Compile`）は、ソースマップで `block_id` のブロックに結び付け、
/// `RawTypst` のブロックのときだけ、`src` の中の **UTF-16 のコード単位**の範囲を付ける（`docs/03_rust_engine.md` §2.2・§2.3）。
/// 誤った数式の変換の警告は、数式の `id`（`math_id`）で式を指し、`block_id` は式を含むいちばん内側のブロック、
/// `range` は式の `src` の中の範囲である（ADR-0011）。
/// 数式の描画（`MathRenderResult::Failed`）の診断は `block_id` を持たず、`range` は式の `src` の中の範囲である。
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct Diagnostic {
    /// 深刻度（エラーまたは警告）。
    pub severity: DiagnosticSeverity,
    /// Typst が返したメッセージ（英語）。
    pub message: String,
    /// 診断が指すブロックの ID。位置を含む最も内側のブロック（変換の警告では、警告の元のノードを含むブロック）。
    /// どのブロックも指さない診断と、数式の描画の診断では `None`。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub block_id: Option<String>,
    /// 誤った数式（インライン・別行のどちらも）の変換の警告のとき、その数式の `id`（`docs/03_rust_engine.md` §2.2）。
    /// ほかの診断では `None`。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub math_id: Option<String>,
    /// 範囲（UTF-16 のコード単位）。文書のコンパイルの診断では、`block_id` が `RawTypst` のブロックのときだけ、
    /// その `src` の中の位置。誤った数式の変換の警告では、`math_id` の式の `src` の中の位置。数式の描画の診断では、式の `src` の中の位置。
    /// どれも、受け取った値をそのまま文字列の位置として使える。
    /// ソースを指さない診断、ブロックの外（プリアンブルなど）を指す診断、`RawTypst` 以外のブロックを指すコンパイルの診断、
    /// 範囲がブロックに収まらない診断（閉じない文字列など。`block_id` は始点のブロック）、
    /// 範囲を持たない数式の誤り（LaTeX の式など）では `None`。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub range: Option<Range<usize>>,
    /// 補足のヒント。
    pub hints: Vec<String>,
}

/// エラーコード（`docs/10_conventions.md` §4）。
///
/// バインディングの境界で `ErrorPayload::code` として TS に渡し、
/// UI では i18n のキー（`error.<エラーコード>`）として使う。
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub enum ErrorCode {
    /// 文書の JSON が壊れている、または型に合わない。
    InvalidDocument,
    /// 文書のスキーマ版が、このエンジンの対応する版より新しい。
    UnsupportedSchema,
    /// Typst のコンパイルまたは PDF の出力に失敗した。
    Compile,
    /// 文書が参照する画像などのアセットが見つからない。
    AssetNotFound,
    /// Typst の `@preview` パッケージの取得・展開に失敗した。
    Package,
    /// 入出力エラー。
    Io,
    /// ほかのアプリがファイルを開いているため、書き込めない（PDF のビューアなど。#555）。
    FileInUse,
    /// 内部エラー。
    Internal,
}

/// Tepst のエンジンの操作が失敗したときのエラー。
#[derive(thiserror::Error, Debug, Clone, PartialEq, Eq)]
pub enum TepstError {
    /// 文書の JSON が壊れている、または型に合わない。
    #[error("文書の形式が正しくありません: {message}")]
    InvalidDocument {
        /// 原因の説明（開発者向け）。
        message: String,
    },
    /// 文書のスキーマ版が、このエンジンの対応する版より新しい。
    #[error("この文書の形式（版 {found}）には対応していません（対応: 版 {max} まで）")]
    UnsupportedSchema {
        /// 文書のスキーマ版。
        found: u32,
        /// このエンジンが対応する最新のスキーマ版。
        max: u32,
    },
    /// Typst のコンパイルまたは PDF の出力に失敗した。
    #[error("コンパイルに失敗しました")]
    Compile {
        /// 失敗の原因となったエラーの診断情報。
        diagnostics: Vec<Diagnostic>,
    },
    /// 文書が参照する画像などのアセットが見つからない。
    #[error("画像などが見つかりません: {path}")]
    AssetNotFound {
        /// 見つからないアセットのパス（`assets/<ファイル名>`）。
        path: String,
    },
    /// Typst の `@preview` パッケージの取得・展開に失敗した。
    #[error("パッケージ {spec} を取得できません: {message}")]
    Package {
        /// パッケージの識別子（例: `@preview/cetz:0.3.4`）。
        spec: String,
        /// 原因の説明（開発者向け）。
        message: String,
    },
    /// 入出力エラー。
    #[error("入出力エラー: {message}")]
    Io {
        /// 原因の説明（開発者向け）。
        message: String,
    },
    /// ほかのアプリがファイルを開いているため、書き込めない（PDF のビューアなど。#555）。
    #[error("ほかのアプリがファイルを開いているため、書き込めません: {message}")]
    FileInUse {
        /// 原因の説明（開発者向け）。
        message: String,
    },
    /// 内部エラー。
    #[error("内部エラー: {message}")]
    Internal {
        /// 原因の説明（開発者向け）。
        message: String,
    },
}

impl TepstError {
    /// このエラーに対応するエラーコードを返す。
    #[must_use]
    pub const fn code(&self) -> ErrorCode {
        match self {
            Self::InvalidDocument { .. } => ErrorCode::InvalidDocument,
            Self::UnsupportedSchema { .. } => ErrorCode::UnsupportedSchema,
            Self::Compile { .. } => ErrorCode::Compile,
            Self::AssetNotFound { .. } => ErrorCode::AssetNotFound,
            Self::Package { .. } => ErrorCode::Package,
            Self::Io { .. } => ErrorCode::Io,
            Self::FileInUse { .. } => ErrorCode::FileInUse,
            Self::Internal { .. } => ErrorCode::Internal,
        }
    }
}

impl From<serde_json::Error> for TepstError {
    fn from(err: serde_json::Error) -> Self {
        // double の範囲を超える数（`1e400` など）は読まない。JS で読むと `Infinity` になり、
        // 書くと `null` に変わってしまうためである（05 §4.2。iwnevaf 決定 / 2026-12-04 / 会話、#156）。
        // `serde_json` の英語の文言では理由が分からないので、位置を付けて言い換える。
        // `serde_json` の列は、数の末尾の文字を指す
        if err.is_syntax() && err.to_string().starts_with("number out of range") {
            return Self::InvalidDocument {
                message: format!(
                    "{} 行 {} 列で終わる数値が大きすぎて扱えません（絶対値が約 1.8e308 までの数だけを扱えます）",
                    err.line(),
                    err.column()
                ),
            };
        }
        Self::InvalidDocument {
            message: err.to_string(),
        }
    }
}

/// `ErrorPayload::detail` に入るバリアント固有の補足情報。
///
/// `serde_json::Value` を直接持つと `serde-wasm-bindgen` の既定設定で JS の `Map` になるため、
/// 型付きの構造体バリアントとしてシリアライズする。
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(untagged)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub enum ErrorDetail {
    /// `TepstError::UnsupportedSchema` の補足情報。
    UnsupportedSchema {
        /// 文書のスキーマ版。
        found: u32,
        /// このエンジンが対応する最新のスキーマ版。
        max: u32,
    },
    /// `TepstError::Compile` の補足情報。
    Compile {
        /// 診断情報の列。
        diagnostics: Vec<Diagnostic>,
    },
    /// `TepstError::AssetNotFound` の補足情報。
    AssetNotFound {
        /// 見つからないアセットのパス（`assets/<ファイル名>`）。
        path: String,
    },
    /// `TepstError::Package` の補足情報。
    Package {
        /// パッケージの識別子（例: `@preview/cetz:0.3.4`）。
        spec: String,
    },
}

/// バインディングの境界で渡すエラーの形（`docs/03_rust_engine.md` §4）。
///
/// TS の `{ code, message, detail? }` と一致させる。
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct ErrorPayload {
    /// エラーコード（`SCREAMING_SNAKE_CASE`）。
    pub code: ErrorCode,
    /// 開発者・ログ向けのメッセージ（`Display` の文字列）。
    pub message: String,
    /// バリアント固有の補足情報（`found` / `max`・`diagnostics` など）。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub detail: Option<ErrorDetail>,
}

impl From<&TepstError> for ErrorPayload {
    fn from(err: &TepstError) -> Self {
        let detail = match err {
            TepstError::UnsupportedSchema { found, max } => Some(ErrorDetail::UnsupportedSchema {
                found: *found,
                max: *max,
            }),
            TepstError::Compile { diagnostics } => Some(ErrorDetail::Compile {
                diagnostics: diagnostics.clone(),
            }),
            TepstError::AssetNotFound { path } => {
                Some(ErrorDetail::AssetNotFound { path: path.clone() })
            }
            TepstError::Package { spec, .. } => Some(ErrorDetail::Package { spec: spec.clone() }),
            TepstError::InvalidDocument { .. }
            | TepstError::Io { .. }
            | TepstError::FileInUse { .. }
            | TepstError::Internal { .. } => None,
        };
        Self {
            code: err.code(),
            message: err.to_string(),
            detail,
        }
    }
}

impl From<TepstError> for ErrorPayload {
    fn from(err: TepstError) -> Self {
        Self::from(&err)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn converts_invalid_document_to_payload_without_detail() {
        let err = TepstError::InvalidDocument {
            message: "壊れた JSON".into(),
        };
        let payload = ErrorPayload::from(&err);
        assert_eq!(payload.code, ErrorCode::InvalidDocument);
        assert_eq!(
            serde_json::to_value(&payload).unwrap(),
            json!({
                "code": "INVALID_DOCUMENT",
                "message": "文書の形式が正しくありません: 壊れた JSON"
            })
        );
    }

    #[test]
    fn converts_unsupported_schema_to_payload_with_found_and_max() {
        let err = TepstError::UnsupportedSchema { found: 9, max: 1 };
        let payload = ErrorPayload::from(err);
        assert_eq!(
            serde_json::to_value(&payload).unwrap(),
            json!({
                "code": "UNSUPPORTED_SCHEMA",
                "message": "この文書の形式（版 9）には対応していません（対応: 版 1 まで）",
                "detail": { "found": 9, "max": 1 }
            })
        );
    }

    #[test]
    fn converts_compile_error_to_payload_with_and_without_position() {
        let err = TepstError::Compile {
            diagnostics: vec![
                Diagnostic {
                    severity: DiagnosticSeverity::Error,
                    message: "unknown variable: x".into(),
                    block_id: Some("block-1".into()),
                    math_id: None,
                    range: Some(0..5),
                    hints: vec!["check the spelling".into()],
                },
                Diagnostic {
                    severity: DiagnosticSeverity::Warning,
                    message: "font not found".into(),
                    block_id: None,
                    math_id: None,
                    range: None,
                    hints: vec![],
                },
                Diagnostic {
                    severity: DiagnosticSeverity::Warning,
                    message: "unclosed delimiter".into(),
                    block_id: Some("block-2".into()),
                    math_id: Some("math-1".into()),
                    range: Some(2..3),
                    hints: vec![],
                },
            ],
        };
        let payload = ErrorPayload::from(&err);
        // block_id・math_id・range が None のときは null ではなくフィールドごと省略されること（10 §3.3）
        assert_eq!(
            serde_json::to_value(&payload).unwrap(),
            json!({
                "code": "COMPILE",
                "message": "コンパイルに失敗しました",
                "detail": {
                    "diagnostics": [
                        {
                            "severity": "error",
                            "message": "unknown variable: x",
                            "blockId": "block-1",
                            "range": { "start": 0, "end": 5 },
                            "hints": ["check the spelling"]
                        },
                        {
                            "severity": "warning",
                            "message": "font not found",
                            "hints": []
                        },
                        {
                            "severity": "warning",
                            "message": "unclosed delimiter",
                            "blockId": "block-2",
                            "mathId": "math-1",
                            "range": { "start": 2, "end": 3 },
                            "hints": []
                        }
                    ]
                }
            })
        );
    }

    #[test]
    fn converts_asset_not_found_to_payload_with_path() {
        let err = TepstError::AssetNotFound {
            path: "assets/a.png".into(),
        };
        assert_eq!(
            serde_json::to_value(ErrorPayload::from(&err)).unwrap(),
            json!({
                "code": "ASSET_NOT_FOUND",
                "message": "画像などが見つかりません: assets/a.png",
                "detail": { "path": "assets/a.png" }
            })
        );
    }

    #[test]
    fn converts_package_error_to_payload_with_spec() {
        let err = TepstError::Package {
            spec: "@preview/cetz:0.3.4".into(),
            message: "HTTP 404".into(),
        };
        assert_eq!(
            serde_json::to_value(ErrorPayload::from(&err)).unwrap(),
            json!({
                "code": "PACKAGE",
                "message": "パッケージ @preview/cetz:0.3.4 を取得できません: HTTP 404",
                "detail": { "spec": "@preview/cetz:0.3.4" }
            })
        );
    }

    #[test]
    fn converts_io_and_internal_errors_to_payload() {
        let io_err = TepstError::Io {
            message: "書き込み失敗".into(),
        };
        assert_eq!(
            serde_json::to_value(ErrorPayload::from(&io_err)).unwrap(),
            json!({
                "code": "IO",
                "message": "入出力エラー: 書き込み失敗"
            })
        );

        let internal_err = TepstError::Internal {
            message: "スレッド異常終了".into(),
        };
        assert_eq!(
            serde_json::to_value(ErrorPayload::from(&internal_err)).unwrap(),
            json!({
                "code": "INTERNAL",
                "message": "内部エラー: スレッド異常終了"
            })
        );
    }

    #[test]
    fn converts_file_in_use_error_to_payload() {
        let error = TepstError::FileInUse {
            message: "a.pdf".into(),
        };
        assert_eq!(
            serde_json::to_value(ErrorPayload::from(&error)).unwrap(),
            json!({
                "code": "FILE_IN_USE",
                "message": "ほかのアプリがファイルを開いているため、書き込めません: a.pdf"
            })
        );
    }
}
