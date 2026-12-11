// 初版: Antigravity / Claude Opus 5.5 (Medium) / 2026-10-31 (#29)

//! 3 ランタイムでの一致（08 §2.3）の基準になる、Rust の直接呼び出しのテスト。
//!
//! `fixtures/documents/` の文書を、`fixtures/assets/` の画像をアセットにして変換・コンパイルし、`fixtures/expected/` の Typst ソース・PDF・`check` の結果
//! （`<名前>.check.json`）と比べる。数式の描画（`MathEngine`）は、`fixtures/math/render-requests.json` の要求を
//! 描き、結果（`fixtures/expected/math/<名前>.json`。成功は `{ "result": .. }`、失敗は `{ "error": .. }`）と比べる。napi（`apps/electron`）と WASM（`apps/web`）の契約テストも同じ期待値と比べるので、
//! 3 つが通れば 3 ランタイムで同じ PDF と同じ `check` の結果（ページ数と診断）が出ることになる。
//! `check` の結果の `elapsedMs` はランタイムで変わるので、期待値では 0 にし、napi と WASM のテストでも 0 にしてから比べる。
//!
//! 期待値の更新（Typst の版を上げたときなど）は次のコマンドで行い、差分を PR で確かめる:
//!
//! ```text
//! cargo test -p tepst-render --test contract -- --ignored update_expected
//! ```
//!
//! （`update_expected` は名前の前方一致で、数式の `update_expected_math` も実行する。）

mod common;

use std::path::PathBuf;
use std::sync::Arc;

use tepst_model::{CheckOptions, ErrorPayload, MathRenderRequest, PdfOptions};
use tepst_render::{MathEngine, MemoryAssetProvider, MemoryPackageProvider, Session};
use typst::foundations::Bytes;

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures")
}

/// 比べる文書の名前。`fixtures/documents/<名前>.json` と `fixtures/expected/<名前>.{typ,pdf}` を使う。
fn cases() -> Vec<String> {
    let dir = fixtures_dir().join("documents");
    let entries = std::fs::read_dir(&dir).unwrap_or_else(|e| panic!("{}: {e}", dir.display()));
    let mut names: Vec<String> = entries
        .map(|entry| entry.unwrap_or_else(|e| panic!("{e}")).path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
        })
        .filter_map(|path| Some(path.file_stem()?.to_string_lossy().into_owned()))
        .collect();
    names.sort();
    assert!(!names.is_empty(), "fixtures/documents/ に文書が無い");
    names
}

fn read_document(name: &str) -> String {
    let path = fixtures_dir().join(format!("documents/{name}.json"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn expected_path(name: &str, extension: &str) -> PathBuf {
    fixtures_dir().join(format!("expected/{name}.{extension}"))
}

/// `fixtures/assets/` のファイルを `assets/<ファイル名>` に置いた、メモリのアセット。
///
/// WASM のテストも同じファイルを `putAsset` で置く。napi のテストは、同じ文書と画像を入れた
/// `fixtures/packages/<名前>.tepst` を開いた作業ディレクトリから読む。
fn fixture_assets() -> MemoryAssetProvider {
    let dir = fixtures_dir().join("assets");
    let assets = MemoryAssetProvider::new();
    let entries = std::fs::read_dir(&dir).unwrap_or_else(|e| panic!("{}: {e}", dir.display()));
    for entry in entries {
        let path = entry.unwrap_or_else(|e| panic!("{e}")).path();
        let name = path
            .file_name()
            .unwrap_or_else(|| panic!("{}: ファイル名が無い", path.display()))
            .to_string_lossy()
            .into_owned();
        let data = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        assets
            .insert(&format!("assets/{name}"), Bytes::new(data))
            .unwrap_or_else(|e| panic!("{name}: {e}"));
    }
    assets
}

/// `check` に渡す世代番号。napi と WASM のテストでも同じ値を渡す。
const CHECK_GENERATION: u32 = 1;

/// バインディングと同じ手順（`tepst_model::load` → `Session::export_pdf`・`Session::check`）で PDF と
/// `check` の結果（整形した JSON）を作る。
///
/// フォントはデスクトップのアプリと同じ同梱フォント（`resources/fonts/`。#122）。Typst ソースは、セッションが
/// フォントの一覧から和文フォントを決めて変換した、実際にコンパイルしたもの。
fn export(doc_json: &str) -> (String, Vec<u8>, String) {
    let doc = tepst_model::load(doc_json).unwrap_or_else(|e| panic!("文書を読み込めない: {e}"));
    let mut session = Session::new(
        common::bundled_fonts(),
        Arc::new(fixture_assets()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let pdf = session
        .export_pdf(&doc, &PdfOptions::default())
        .unwrap_or_else(|e| panic!("コンパイルできない: {e}"));
    let source = session.typst_source().to_owned();
    // 時計を渡さないので elapsedMs は 0 になる
    let check = session
        .check(
            &doc,
            &CheckOptions {
                generation: CHECK_GENERATION,
            },
        )
        .unwrap_or_else(|e| panic!("check できない: {e}"));
    let check = serde_json::to_string_pretty(&check)
        .unwrap_or_else(|e| panic!("JSON にできない: {e}"))
        + "
";
    (source, pdf, check)
}

#[test]
fn native_output_matches_expected() {
    for name in cases() {
        let (source, pdf, check) = export(&read_document(&name));

        let typ_path = expected_path(&name, "typ");
        let expected_source = std::fs::read_to_string(&typ_path)
            .unwrap_or_else(|e| panic!("{}: {e}", typ_path.display()));
        assert_eq!(
            source, expected_source,
            "{name}: Typst ソースが期待値と違う"
        );

        let pdf_path = expected_path(&name, "pdf");
        let expected_pdf =
            std::fs::read(&pdf_path).unwrap_or_else(|e| panic!("{}: {e}", pdf_path.display()));
        // バイト列そのものを assert_eq! で出すと長すぎるので、長さだけを出す
        assert!(
            pdf == expected_pdf,
            "{name}: PDF が期待値と違う（実際 {} バイト / 期待 {} バイト）。\
             意図した変更なら、モジュールの説明のコマンドで期待値を更新する",
            pdf.len(),
            expected_pdf.len()
        );

        let check_path = expected_path(&name, "check.json");
        let expected_check = std::fs::read_to_string(&check_path)
            .unwrap_or_else(|e| panic!("{}: {e}", check_path.display()));
        assert_eq!(check, expected_check, "{name}: check の結果が期待値と違う");
    }
}

/// 期待値を書き出す。通常のテストでは実行しない（`--ignored` を付けたときだけ）。
#[test]
#[ignore = "期待値を更新するときだけ手で実行する"]
fn update_expected() {
    std::fs::create_dir_all(fixtures_dir().join("expected")).unwrap();
    for name in cases() {
        let (source, pdf, check) = export(&read_document(&name));
        std::fs::write(expected_path(&name, "typ"), source).unwrap();
        std::fs::write(expected_path(&name, "pdf"), pdf).unwrap();
        std::fs::write(expected_path(&name, "check.json"), check).unwrap();
    }
}

/// 数式の描画の要求（名前と要求の JSON）。napi と WASM のテストも同じファイルを読む。
fn math_cases() -> Vec<(String, String)> {
    let path = fixtures_dir().join("math/render-requests.json");
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    assert!(!cases.is_empty(), "数式の描画の要求が無い");
    cases
        .into_iter()
        .map(|case| {
            let name = case["name"]
                .as_str()
                .unwrap_or_else(|| panic!("name が無い"))
                .to_owned();
            // バインディングと同じく、要求は JSON の文字列で渡す
            (name, case["request"].to_string())
        })
        .collect()
}

/// バインディングと同じ手順（`tepst_model::load_options` → `MathEngine::render`）で描き、結果を整形した JSON にする。
/// 1 つのエンジンで順に描く（結果は要求だけで決まるので、順番に左右されない）。
fn render_math_cases() -> Vec<(String, String)> {
    let mut engine = MathEngine::new(common::bundled_fonts());
    math_cases()
        .into_iter()
        .map(|(name, request_json)| {
            let outcome = tepst_model::load_options::<MathRenderRequest>(&request_json)
                .and_then(|request| engine.render(&request));
            let value = match outcome {
                Ok(result) => serde_json::json!({ "result": result }),
                Err(error) => serde_json::json!({ "error": ErrorPayload::from(&error) }),
            };
            let json = serde_json::to_string_pretty(&value)
                .unwrap_or_else(|e| panic!("JSON にできない: {e}"))
                + "
";
            (name, json)
        })
        .collect()
}

fn expected_math_path(name: &str) -> PathBuf {
    fixtures_dir().join(format!("expected/math/{name}.json"))
}

#[test]
fn native_math_output_matches_expected() {
    for (name, actual) in render_math_cases() {
        let path = expected_math_path(&name);
        let expected =
            std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        assert_eq!(actual, expected, "{name}: 数式の描画の結果が期待値と違う");
    }
}

/// 数式の描画の期待値を書き出す。通常のテストでは実行しない（`--ignored` を付けたときだけ）。
#[test]
#[ignore = "期待値を更新するときだけ手で実行する"]
fn update_expected_math() {
    std::fs::create_dir_all(fixtures_dir().join("expected/math")).unwrap();
    for (name, json) in render_math_cases() {
        std::fs::write(expected_math_path(&name), json).unwrap();
    }
}
