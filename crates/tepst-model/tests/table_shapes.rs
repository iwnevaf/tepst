// 初版: Claude Code / Sonnet 5.5 / 2026-11-25 (#386)

//! 表の形の標本（`tests/fixtures/table-shapes.json`）と、`load` の形の検査（`docs/05_document_model.md` §2）の一致を確かめる。
//!
//! 同じファイルを TS のテストのオラクル（#381。04 §4.7.10）も読み、Rust の検査と食い違わないことを確かめる。
//! 標本を足すときは、このファイルの期待（`valid`・`kind`）だけを書き、判定は `load` に任せる。

#![allow(clippy::unwrap_used, reason = "テストでは unwrap を許す")]

use serde::Deserialize;
use serde_json::{Value, json};
use tepst_model::load;

const SHAPES: &str = include_str!("fixtures/table-shapes.json");

/// 標本の 1 件。
#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct Shape {
    /// 標本の説明。
    name: String,
    /// 正しい形なら `true`。
    valid: bool,
    /// 不正な形の種類（05 §2）。正しい形では持たない。
    kind: Option<String>,
    /// 正規形（既定値を書かない形）でないなら `false`。省略すると正規形（正しい形だけが持てる）。
    ///
    /// 正規形の標本は、#381 の往復（AST → PM → AST）で元に戻る入力に使える。
    canonical: Option<bool>,
    /// AST の `table` ブロック。
    table: Value,
}

/// 05 §2 の不正な形の種類。標本はこのすべてを 1 つ以上ずつ持つ。
const KINDS: [&str; 9] = [
    "noRows",
    "emptyFirstRow",
    "columnMismatch",
    "rowSpanOverflow",
    "overlapRowSpan",
    "zeroSpan",
    "headerRowsOverflow",
    "headerColumnsOverflow",
    "headerRowSpanOverflow",
];

/// `kind` ごとの、形の検査のエラーメッセージの断片（`node.rs` の `check_table_shape`）。どれかを含めばよい。
fn message_fragments(kind: &str) -> &'static [&'static str] {
    match kind {
        "noRows" => &["1 行以上"],
        "emptyFirstRow" => &["1 行目にセルがありません"],
        "columnMismatch" => &["列の数が 1 行目と合いません", "列の数を超えています"],
        "rowSpanOverflow" => &["表の外にはみ出しています"],
        "overlapRowSpan" => &["重なっています"],
        "zeroSpan" => &["1 以上でなければなりません"],
        "headerRowsOverflow" => &["headerRows が行の数を超えています"],
        "headerColumnsOverflow" => &["headerColumns が列の数を超えています"],
        "headerRowSpanOverflow" => &["見出し行の外にはみ出しています"],
        _ => &[],
    }
}

fn shapes() -> Vec<Shape> {
    serde_json::from_str(SHAPES).unwrap()
}

/// 表を 1 つだけ持つ文書。
fn document(table: &Value) -> String {
    json!({
        "schemaVersion": 1,
        "meta": {
            "title": "",
            "author": "",
            "lang": "ja",
            "createdAt": "2026-11-25T00:00:00Z",
            "updatedAt": "2026-11-25T00:00:00Z",
            "generator": "tepst/1.0.0-alpha.0"
        },
        "settings": {
            "page": {
                "paper": "a4",
                "orientation": "portrait",
                "margin": { "top": "25mm", "bottom": "25mm", "left": "20mm", "right": "20mm" },
                "columns": 1
            },
            "text": {
                "font": ["XITS", "Noto Serif JP"],
                "size": "10.5pt",
                "lang": "ja",
                "leading": "1.0em",
                "justify": true
            },
            "heading": { "numbering": "1.1" },
            "math": { "trailingPunctuation": [",", "."] },
            "template": "default",
            "plugins": []
        },
        "body": [table]
    })
    .to_string()
}

// 契約: 各標本の `load` の成否が、ファイルの期待と一致する
#[test]
fn load_matches_the_expectation_of_each_shape() {
    let shapes = shapes();
    assert!(!shapes.is_empty());
    for shape in &shapes {
        let result = load(&document(&shape.table));
        assert_eq!(result.is_ok(), shape.valid, "{}: {result:?}", shape.name);
        // 不正な標本は、綴りの誤りなど別の理由ではなく、`kind` が示す形の検査で落ちること
        if let (Err(error), Some(kind)) = (&result, &shape.kind) {
            let message = error.to_string();
            assert!(
                message_fragments(kind)
                    .iter()
                    .any(|fragment| message.contains(fragment)),
                "{}: kind {kind} と違う理由で落ちた: {message}",
                shape.name
            );
        }
    }
}

// 標本の網羅: 不正な形の種類（05 §2）を 1 つ以上ずつ持ち、正しい形にも標本がある
#[test]
fn shapes_cover_every_kind_of_malformed_shape() {
    let shapes = shapes();
    for kind in KINDS {
        assert!(
            shapes
                .iter()
                .any(|shape| !shape.valid && shape.kind.as_deref() == Some(kind)),
            "不正な形の種類 {kind} の標本が無い"
        );
    }
    for shape in &shapes {
        assert_eq!(
            shape.valid,
            shape.kind.is_none(),
            "{}: kind は不正な形だけが持つ",
            shape.name
        );
        if let Some(kind) = &shape.kind {
            assert!(
                KINDS.contains(&kind.as_str()),
                "{}: 未知の kind {kind}",
                shape.name
            );
        }
    }
    assert!(shapes.iter().any(|shape| shape.valid));
}

// 正規形の標本は、読み込んで書き出すと元の JSON と同じになる（05 §2 の「既定値なら書かない」）。
// 既定値を書いた標本（`canonical: false`）は、書き出すと既定値が消えて変わる。
#[test]
fn canonical_shapes_round_trip_through_load() {
    let mut canonical = 0;
    for shape in shapes().iter().filter(|shape| shape.valid) {
        let document: Value = serde_json::from_str(&document(&shape.table)).unwrap();
        let loaded = load(&document.to_string()).unwrap();
        let written = serde_json::to_value(&loaded).unwrap();
        let same = written["body"][0] == shape.table;
        assert_eq!(same, shape.canonical != Some(false), "{}", shape.name);
        canonical += usize::from(same);
    }
    assert!(canonical > 0);
}

// `name` は TS 側でテスト名に使うので、重複しない
#[test]
fn shape_names_are_unique() {
    let shapes = shapes();
    let names: std::collections::HashSet<&str> =
        shapes.iter().map(|shape| shape.name.as_str()).collect();
    assert_eq!(names.len(), shapes.len());
}
