// 初版: Claude Code / claude-opus-5-5 / 2026-11-09 (#110)

//! LaTeX の数式の標本（`fixtures/math/`）を、`typst` の式と同じ経路（`tepst_model::load` → `Session::export_pdf`）で
//! 組版する。変換の結果は `tepst-convert` の `tests/latex_samples.rs` がスナップショットで固定している。
//!
//! 組版できるはずの標本を 1 つの文書にまとめ、実行時に失敗する標本は枠と警告になり、PDF を出力できることを確かめる。

mod common;

use std::path::PathBuf;
use std::sync::Arc;

use tepst_model::{CheckOptions, PdfOptions};
use tepst_render::{MemoryAssetProvider, MemoryPackageProvider, Session};

/// 標本の 1 行（名前・LaTeX）。3 列目の手書きの正解はここでは使わない。
fn read_samples(file: &str) -> Vec<(String, String)> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/math")
        .join(file);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    text.lines()
        .filter(|line| !line.is_empty())
        .map(|line| {
            let mut columns = line.split('\t');
            let name = columns.next().unwrap_or_default().to_owned();
            let latex = columns.next().unwrap_or_default().to_owned();
            (name, latex)
        })
        .collect()
}

/// JSON の文字列リテラルにする（標本は制御文字を含まない）。
fn json_string(text: &str) -> String {
    let mut out = String::from('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

/// 式をディスプレイの数式として 1 つずつ並べた文書。
fn document(syntax: &str, sources: &[&str]) -> String {
    let body = sources
        .iter()
        .enumerate()
        .map(|(index, src)| {
            format!(
                r#"{{"type":"paragraph","id":"019a3b2c-7d4e-7a10-8b1c-{index:012x}","children":[{{"type":"math","id":"019a3b2c-7d4e-7a10-8b1d-{index:012x}","display":true,"syntax":"{syntax}","src":{}}}]}}"#,
                json_string(src)
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    format!(
        r#"{{"schemaVersion":1,
"meta":{{"title":"","author":"","lang":"ja","createdAt":"2026-11-09T00:00:00Z","updatedAt":"2026-11-09T00:00:00Z","generator":"tepst/1.0.0-alpha.0"}},
"settings":{{"page":{{"paper":"a4","orientation":"portrait","margin":{{"top":"25mm","bottom":"25mm","left":"20mm","right":"20mm"}},"columns":1}},
"text":{{"font":["XITS","Noto Serif JP"],"size":"10.5pt","lang":"ja","leading":"1.0em","justify":true}},
"heading":{{"numbering":"1.1"}},"math":{{"trailingPunctuation":[",","."]}},"template":"default","plugins":[]}},
"body":[{body}]}}"#
    )
}

/// 変換・実行時の診断と、PDF を書き出せたか。
fn export(doc_json: &str) -> (Vec<String>, bool) {
    let doc = tepst_model::load(doc_json).unwrap_or_else(|e| panic!("文書を読み込めない: {e}"));
    let mut session = Session::new(
        common::bundled_fonts(),
        Arc::new(MemoryAssetProvider::new()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let warnings = session
        .check(&doc, &CheckOptions { generation: 1 })
        .unwrap_or_else(|e| panic!("検査できない: {e}"))
        .diagnostics
        .into_iter()
        .map(|diagnostic| diagnostic.message)
        .collect();
    let ok = session.export_pdf(&doc, &PdfOptions::default()).is_ok();
    (warnings, ok)
}

#[test]
fn all_latex_samples_compile() {
    // 試作 S6 では、48 件すべてが Typst 0.15.1 でコンパイルできた（ADR-0004）
    // `big`（`\Big[`）は、変換器が括弧を黙って消すので使えない命令にしている。「数式のエラー」の枠になり、
    // 文書の他の部分は組版される
    let samples = read_samples("latex-samples.tsv");
    let sources: Vec<&str> = samples.iter().map(|(_, latex)| latex.as_str()).collect();
    let (warnings, ok) = export(&document("latex", &sources));
    assert_eq!(warnings, ["この LaTeX の命令は使えません: \\Big"]);
    assert!(ok, "標本の文書を組版できない");
}

#[test]
fn latex_gui_samples_compile_and_raw_library_output_is_framed() {
    // GUI の部品が保存する形（`latex-expanded`、未入力の枠は `\square`。06 §2.1）は組版できる
    let samples = read_samples("latex-gui-samples.tsv");
    let is_raw = |name: &str| name == "raw-special" || name.starts_with("placeholder-");
    let stored: Vec<&str> = samples
        .iter()
        .filter(|(name, _)| !is_raw(name))
        .map(|(_, latex)| latex.as_str())
        .collect();
    assert_eq!(stored.len(), 8);
    let (warnings, ok) = export(&document("latex-gui", &stored));
    assert_eq!(warnings, Vec::<String>::new());
    assert!(ok, "GUI の標本の文書を組版できない");

    // ライブラリ固有の命令（`\exponentialE`）と未入力の枠（`\placeholder{}`）は、変換器が知らない名前のまま
    // 出力し、評価で失敗する。保存の前に置き換えるので（06 §2.1）、文書には現れないが、
    // そのまま渡されても #127 の分離で枠と警告になり、PDF を出力できる
    for (name, latex) in samples.iter().filter(|(name, _)| is_raw(name)) {
        let (warnings, ok) = export(&document("latex-gui", &[latex.as_str()]));
        assert_eq!(warnings.len(), 1, "{name}: {warnings:?}");
        assert!(
            warnings[0].contains("数式を組版できません"),
            "{name}: {warnings:?}"
        );
        assert!(ok, "{name}: 誤った式を枠にした PDF を出力できない");
    }
}

#[test]
fn allowed_literals_and_largest_values_compile() {
    // 括弧の無い行列（`mat(delim: #none, ..)`）、`\phantom`（`#hide`）、数の引数の上限ちょうど（1000）。
    // 上限は、Typst のレイアウトが panic する値（`1e308pt`）を拒むためのもので、上限そのものは組版できる
    let sources = [
        r"\begin{matrix} a & b \\ c & d \end{matrix}",
        r"\begin{array}{cc} a & b \end{array}",
        r"\phantom{x} + y",
        r"a \hspace{1000pt} b",
        r"\hspace{-1000pt} a",
        r"\boxed{x}",
    ];
    let (warnings, ok) = export(&document("latex", &sources));
    assert_eq!(warnings, Vec::<String>::new());
    assert!(ok, "組版できない");
}
