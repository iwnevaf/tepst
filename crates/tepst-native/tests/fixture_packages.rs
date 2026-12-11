// 初版: Claude Code / Opus 5.5 / 2026-11-18 (#130)

//! 画像のある fixtures（03 §3、08 §2.3）のデスクトップの経路のテスト。
//!
//! `fixtures/packages/<名前>.tepst` は、`fixtures/documents/<名前>.json` と、その図が指す `fixtures/assets/` の画像を
//! 入れたパッケージである。napi の契約テストはこれを `DocumentFiles` で開き、作業ディレクトリの画像で組版する。
//! ここでは、パッケージが元の文書・画像と食い違っていないことと、作業ディレクトリから読んだ画像で
//! `fixtures/expected/<名前>.pdf`（Rust の契約テストがメモリの画像で作る期待値）と同じ PDF になることを確かめる。
//!
//! パッケージの作り直し（文書か画像を変えたとき）は次のコマンドで行う:
//!
//! ```text
//! cargo test -p tepst-native --test fixture_packages -- --ignored update_fixture_packages
//! ```

#![expect(
    clippy::unwrap_used,
    reason = "テストの補助の関数は、fixtures が読めなければ止めてよい"
)]

use std::path::PathBuf;
use std::sync::Arc;

use tepst_model::{DocumentFormat, PdfOptions};
use tepst_native::{DocumentFiles, save_package};
use tepst_render::{AssetProvider, Bytes, MemoryPackageProvider, Session};

/// パッケージを持つ fixtures の名前。
const PACKAGES: &[&str] = &["figure-en", "pendulum-ja"];

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures")
}

fn package_path(name: &str) -> PathBuf {
    fixtures_dir().join(format!("packages/{name}.tepst"))
}

fn document_json(name: &str) -> String {
    let path = fixtures_dir().join(format!("documents/{name}.json"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// パッケージの中の `document.json`。
fn package_document_json(name: &str) -> String {
    let file = std::fs::File::open(package_path(name)).unwrap();
    let mut archive = zip::ZipArchive::new(file).unwrap();
    let mut entry = archive.by_name("document.json").unwrap();
    let mut json = String::new();
    std::io::Read::read_to_string(&mut entry, &mut json).unwrap();
    json
}

/// 文書の図が指すアセットのパス（`assets/<ファイル名>`。重複を除き、名前順）。
///
/// fixtures の図は本文の直下にだけ置く。
fn figure_assets(name: &str) -> Vec<String> {
    let doc: serde_json::Value = serde_json::from_str(&document_json(name)).unwrap();
    let mut assets: Vec<String> = doc["body"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|block| block["type"] == "figure")
        .filter_map(|block| block["asset"].as_str().map(str::to_owned))
        .collect();
    assets.sort();
    assets.dedup();
    assets
}

fn temp_dir(name: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!(
        "tepst-native-fixture-packages-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&path);
    std::fs::create_dir_all(&path).unwrap();
    path
}

#[test]
fn packages_open_to_the_documents_and_render_the_expected_pdf() {
    let work = temp_dir("open");
    let files = DocumentFiles::new(work.join("work"));
    for name in PACKAGES {
        let opened = files
            .open(&package_path(name))
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        // 開くと印の無い id は振り直される（05 §4.3）ので、ZIP の中の document.json そのものを比べる
        let expected = tepst_model::load(&document_json(name)).unwrap();
        assert_eq!(
            tepst_model::load(&package_document_json(name)).unwrap(),
            expected,
            "{name}: パッケージの文書が fixtures/documents と違う。update_fixture_packages で作り直す"
        );
        assert_eq!(opened.opened.document.body.len(), expected.body.len());
        assert_eq!(opened.opened.document.meta.doc_id, expected.meta.doc_id);

        let assets = files.store_assets(&opened.assets.id).unwrap();
        let paths = figure_assets(name);
        assert!(!paths.is_empty(), "{name}: 図が無い");
        for path in &paths {
            let file = fixtures_dir().join(path);
            let data = std::fs::read(&file).unwrap_or_else(|e| panic!("{}: {e}", file.display()));
            assert_eq!(
                assets.read(path).unwrap_or_else(|e| panic!("{path}: {e}")),
                Bytes::new(data),
                "{name}: {path} が fixtures/assets と違う"
            );
        }

        // バインディングと同じく、文書は fixtures/documents の JSON を渡す（03 §5）
        // フォントは契約テストと同じ同梱フォント（#122）
        let fonts = tepst_native::load_fonts(&fixtures_dir().join("../resources/fonts"))
            .unwrap_or_else(|e| panic!("{e}"));
        let mut session = Session::new(
            Arc::new(fonts),
            Arc::new(assets),
            Arc::new(MemoryPackageProvider::new()),
        );
        let pdf = session
            .export_pdf(&expected, &PdfOptions::default())
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        let expected_pdf = std::fs::read(fixtures_dir().join(format!("expected/{name}.pdf")))
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(
            pdf == expected_pdf,
            "{name}: 作業ディレクトリの画像で作った PDF が期待値と違う（実際 {} バイト / 期待 {} バイト）",
            pdf.len(),
            expected_pdf.len()
        );
    }
    files.remove_work_dirs();
    let _ = std::fs::remove_dir_all(&work);
}

/// パッケージを書き出す。通常のテストでは実行しない（`--ignored` を付けたときだけ）。
#[test]
#[ignore = "パッケージを作り直すときだけ手で実行する"]
fn update_fixture_packages() {
    std::fs::create_dir_all(fixtures_dir().join("packages")).unwrap();
    for name in PACKAGES {
        let work = temp_dir(name);
        let asset_dir = work.join("assets");
        std::fs::create_dir_all(&asset_dir).unwrap();
        for path in figure_assets(name) {
            let file_name = path.strip_prefix("assets/").unwrap();
            std::fs::copy(fixtures_dir().join(&path), asset_dir.join(file_name)).unwrap();
        }
        let doc = tepst_model::load(&document_json(name)).unwrap();
        save_package(
            &package_path(name),
            &doc,
            &asset_dir,
            DocumentFormat::Package,
        )
        .unwrap();
        let _ = std::fs::remove_dir_all(&work);
    }
}
