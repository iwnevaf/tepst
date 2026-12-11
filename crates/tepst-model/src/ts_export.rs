// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#20)

//! TS の型を `packages/platform/src/generated` に書き出す（`pnpm gen:types`。`docs/07_build_and_release.md` §2）。
//!
//! `#[ts(export)]` と環境変数 `TS_RS_EXPORT_DIR` で出力先を決める方法もあるが、出力先をこのファイルの 1 か所で決め、
//! OS ごとの環境変数の書き方の違いを避けるため、テストから明示的に書き出す。
//! ファイルの書き出しはこのテストの中だけで行い、ライブラリ本体の WASM 互換を保つ（02 §8 の 1）。
//! `--all-features` の `cargo test` で生成物が書き換わらないように `#[ignore]` にし、`pnpm gen:types` から
//! `--ignored` を付けて実行する。

use std::path::Path;

use ts_rs::{Config, TS};

use crate::DocumentFormat;
use crate::document::Document;
use crate::engine::{
    CheckOptions, CheckResult, EngineVersion, MathCheckRequest, MathCheckResult, MathRenderRequest,
    MathRenderResult, PdfOptions, PreviewOptions, PreviewResult,
};
use crate::error::ErrorPayload;
use crate::open::OpenedDocument;
use crate::settings::DocumentMeta;

#[test]
#[ignore = "生成物を書き換えるので、pnpm gen:types から明示的に実行する"]
fn export_typescript_bindings() {
    let out_dir =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/platform/src/generated");
    // 型の名前を変えたときに古いファイルが残らないように、毎回作り直す
    if out_dir.exists() {
        std::fs::remove_dir_all(&out_dir).unwrap();
    }
    let cfg = Config::new().with_out_dir(&out_dir);
    // Document・ErrorPayload・OpenedDocument が参照する型（BlockNode・ErrorCode・ErrorDetail・Diagnostic・
    // ExternalToolSigns など）もまとめて書き出される
    Document::export_all(&cfg).unwrap();
    ErrorPayload::export_all(&cfg).unwrap();
    OpenedDocument::export_all(&cfg).unwrap();
    DocumentFormat::export_all(&cfg).unwrap();
    // エンジンの版とビルド識別子（03 §5）
    EngineVersion::export_all(&cfg).unwrap();
    // エンジンの操作のオプションと結果（03 §3）。PageOut は PreviewResult と一緒に書き出される
    PreviewOptions::export_all(&cfg).unwrap();
    PreviewResult::export_all(&cfg).unwrap();
    CheckOptions::export_all(&cfg).unwrap();
    CheckResult::export_all(&cfg).unwrap();
    PdfOptions::export_all(&cfg).unwrap();
    // 数式の描画（03 §3.6）。MathMode・MathStyle は MathRenderRequest と一緒に書き出される
    MathRenderRequest::export_all(&cfg).unwrap();
    MathRenderResult::export_all(&cfg).unwrap();
    // 数式の書き方の検査（03 §2.7）。MathErrorCode は MathCheckResult と一緒に書き出される
    MathCheckRequest::export_all(&cfg).unwrap();
    MathCheckResult::export_all(&cfg).unwrap();
    // 時刻とアプリの版だけは TS の呼び出し元が埋める。既定値の正本は Rust に保つ（#161）。
    let defaults = Document::new(DocumentMeta::new("", ""), Vec::new());
    let json = serde_json::to_string_pretty(&defaults).unwrap();
    std::fs::write(out_dir.join("defaults.json"), format!("{json}\n")).unwrap();
}
