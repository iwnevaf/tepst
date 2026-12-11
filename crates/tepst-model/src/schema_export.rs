// 初版: Copilot CLI / Auto / 2026-11-10 (#143)

//! `document.json` の JSON Schema を生成・検証するテスト。
//!
//! 公開する Schema（`schemas/document.schema.json`）が型と一致すること、文書の fixtures を通すこと、
//! `load` が拒否する文書を Schema も拒否することを確かめる（05 §4.2）。

use std::fs;
use std::path::{Path, PathBuf};

use jsonschema::Validator;
use schemars::schema_for;
use serde_json::{Value, json};

use crate::document::Document;
use crate::load;
use crate::node::{
    KNOWN_BLOCK_TYPES, KNOWN_INLINE_TYPES, is_known_block_type, is_known_inline_type,
};

/// 公開する Schema の場所（crate のディレクトリから）。
const SCHEMA_PATH: &str = "../../schemas/document.schema.json";

/// 文書の fixtures のディレクトリ（crate のディレクトリから）。中の `*.json` を全部調べる。
const FIXTURE_DIRS: [&str; 3] = [
    "tests/fixtures/v1",
    "tests/fixtures/canonical",
    "../../fixtures/documents",
];

/// `u32` を超える値。
const OVER_U32: u64 = 1 << 32;

fn crate_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

/// 型から生成した Schema。
fn generated_schema() -> Value {
    serde_json::to_value(schema_for!(Document)).expect("JSON Schema を JSON に変換できません")
}

/// リポジトリに置いた（公開する）Schema。
fn committed_schema() -> Value {
    let text = fs::read_to_string(crate_root().join(SCHEMA_PATH))
        .expect("公開する JSON Schema がありません。`pnpm gen:schema` を実行してください");
    serde_json::from_str(&text).expect("公開する JSON Schema が壊れています")
}

fn validator() -> Validator {
    jsonschema::validator_for(&committed_schema()).expect("JSON Schema が不正です")
}

#[test]
#[ignore = "生成物を書き換えるので、明示的に実行する"]
fn export_json_schema() {
    let path = crate_root().join(SCHEMA_PATH);
    let parent = path.parent().expect("スキーマの出力先に親が必要");
    fs::create_dir_all(parent).expect("スキーマの出力先を作成できません");
    let text = serde_json::to_string_pretty(&generated_schema())
        .expect("JSON Schema を JSON に変換できません");
    fs::write(path, format!("{text}\n")).expect("JSON Schema を書き出せません");
}

// 型を変えたのに生成し直していない Schema を公開しない。整形（Prettier）の差は見ないよう、値で比べる
#[test]
fn committed_schema_matches_the_types() {
    assert!(
        committed_schema() == generated_schema(),
        "schemas/document.schema.json が tepst-model の型と一致しません。`pnpm gen:schema` を実行してください"
    );
}

/// ノードの型の名前、既知の `type` の一覧、読み込みで既知かどうかの判定。
type KnownTypes = (&'static str, &'static [&'static str], fn(&str) -> bool);

// Schema の未知のノードから除く `type` の一覧が、読み込みで既知とする `type` と一致する。
// 一覧の各値が読み込みで既知であること（一覧 ⊆ 読み込み）と、一覧が Schema の既知のノードの分岐の
// `type`（`BlockNode` / `InlineNode` の列挙子。読み込みの各 `type` はどれかの列挙子になる）と
// 一致すること（読み込み ⊆ 一覧）を確かめる
#[test]
fn known_type_lists_match_the_readers() {
    let schema = generated_schema();
    let lists: [KnownTypes; 2] = [
        ("BlockNode", &KNOWN_BLOCK_TYPES, is_known_block_type),
        ("InlineNode", &KNOWN_INLINE_TYPES, is_known_inline_type),
    ];
    for (name, list, is_known) in lists {
        let mut in_schema: Vec<&str> = schema["$defs"][name]["anyOf"]
            .as_array()
            .expect("ノードの Schema は anyOf のはず")
            .iter()
            .filter_map(|branch| branch["properties"]["type"]["const"].as_str())
            .collect();
        in_schema.sort_unstable();
        let mut listed = list.to_vec();
        listed.sort_unstable();
        assert_eq!(in_schema, listed, "{name}");
        for ty in list {
            assert!(is_known(ty), "{name}: {ty}");
        }
    }
    for ty in KNOWN_BLOCK_TYPES {
        assert!(!is_known_inline_type(ty), "{ty}");
    }
    for ty in KNOWN_INLINE_TYPES {
        assert!(!is_known_block_type(ty), "{ty}");
    }
}

// 符号なし整数には上限を明示する。`format` は Draft 2020-12 では注釈なので、上限の検査にならない
#[test]
fn unsigned_integers_have_a_maximum() {
    fn walk(value: &Value, path: &str, missing: &mut Vec<String>) {
        match value {
            Value::Object(map) => {
                let unsigned = map
                    .get("format")
                    .and_then(Value::as_str)
                    .is_some_and(|format| format.starts_with("uint"));
                if unsigned && !map.contains_key("maximum") {
                    missing.push(path.to_owned());
                }
                for (key, child) in map {
                    walk(child, &format!("{path}/{key}"), missing);
                }
            }
            Value::Array(items) => {
                for (index, child) in items.iter().enumerate() {
                    walk(child, &format!("{path}/{index}"), missing);
                }
            }
            _ => {}
        }
    }
    let mut missing = Vec::new();
    walk(&generated_schema(), "#", &mut missing);
    assert!(missing.is_empty(), "上限の無い符号なし整数: {missing:?}");
}

/// 文書の fixtures のパス。どのディレクトリにも 1 つ以上ある。
fn document_fixtures() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for directory in FIXTURE_DIRS {
        let mut found: Vec<PathBuf> = fs::read_dir(crate_root().join(directory))
            .expect("fixtures のディレクトリがありません")
            .map(|entry| entry.expect("fixtures のディレクトリを読めません").path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
            .collect();
        assert!(!found.is_empty(), "{directory} に fixtures がありません");
        found.sort();
        paths.extend(found);
    }
    paths
}

#[test]
fn all_document_fixtures_match_json_schema() {
    let validator = validator();
    for path in document_fixtures() {
        let text = fs::read_to_string(&path).expect("fixture を読めません");
        let fixture: Value = serde_json::from_str(&text).expect("fixture が壊れています");
        let errors: Vec<String> = validator
            .iter_errors(&fixture)
            .map(|error| format!("{}: {error}", error.instance_path()))
            .collect();
        assert!(
            errors.is_empty(),
            "fixture が JSON Schema に適合しません: {}: {errors:?}",
            path.display()
        );
        // 文書の fixtures なので、`load` も読める
        assert!(load(&text).is_ok(), "{}", path.display());
    }
}

/// 検査に使う元の文書（`load` も Schema も通る）。
fn base_document() -> Value {
    serde_json::from_str(include_str!("../tests/fixtures/v1/paragraph.json"))
        .expect("fixture が壊れています")
}

/// ブロックを 1 つだけ持つ文書。
fn with_block(block: &Value) -> Value {
    let mut document = base_document();
    document["body"] = json!([block]);
    document
}

/// インラインを 1 つだけ持つ段落の文書。
fn with_inline(inline: &Value) -> Value {
    with_block(&json!({ "type": "paragraph", "id": "p", "children": [inline] }))
}

/// セルを 1 つだけ持つ表。
fn table_with_cell(cell: &Value) -> Value {
    json!({ "type": "table", "id": "t", "rows": [{ "id": "r", "cells": [cell] }] })
}

/// 既知のブロックの最小の形（省略できるキーを持たない）。
fn known_blocks() -> Vec<Value> {
    vec![
        json!({ "type": "title", "id": "t", "children": [] }),
        json!({ "type": "heading", "id": "h", "level": 1, "children": [] }),
        json!({ "type": "paragraph", "id": "p", "children": [] }),
        json!({ "type": "bulletList", "id": "l", "items": [] }),
        json!({ "type": "orderedList", "id": "l", "items": [] }),
        json!({ "type": "blockquote", "id": "q", "children": [] }),
        json!({ "type": "codeBlock", "id": "c", "src": "" }),
        json!({ "type": "figure", "id": "f", "asset": "assets/a.png", "caption": [] }),
        table_with_cell(&json!({ "id": "c", "children": [] })),
        json!({ "type": "horizontalRule", "id": "r" }),
        json!({ "type": "pageBreak", "id": "b" }),
        json!({ "type": "rawTypst", "id": "t", "src": "" }),
        json!({ "type": "pluginBlock", "id": "x", "plugin": "p", "node": "n" }),
    ]
}

/// 既知のインラインの最小の形。
fn known_inlines() -> Vec<Value> {
    vec![
        json!({ "type": "text", "text": "a" }),
        json!({ "type": "math", "id": "m", "syntax": "typst", "src": "" }),
        json!({ "type": "hardBreak" }),
        json!({ "type": "footnote", "content": [] }),
        json!({ "type": "link", "url": "https://typst.app", "children": [] }),
        json!({ "type": "pluginInline", "plugin": "p", "node": "n" }),
    ]
}

fn with_field(value: &Value, key: &str, field: Value) -> Value {
    let mut value = value.clone();
    value[key] = field;
    value
}

fn without_field(value: &Value, key: &str) -> Value {
    let mut value = value.clone();
    value
        .as_object_mut()
        .expect("オブジェクトのはず")
        .remove(key);
    value
}

/// `type` 以外のキー（最小の形では、どれも必須）。
fn required_keys(node: &Value) -> Vec<String> {
    node.as_object()
        .expect("オブジェクトのはず")
        .keys()
        .filter(|key| *key != "type")
        .cloned()
        .collect()
}

/// `load` が拒否する文書と、その説明。
#[expect(
    clippy::too_many_lines,
    reason = "検査する文書の一覧なので、分けると読みにくい"
)]
fn invalid_documents() -> Vec<(String, Value)> {
    let mut cases: Vec<(String, Value)> = Vec::new();
    let mut add = |name: String, document: Value| cases.push((name, document));

    // 文書の版（今の版だけを表す）
    for version in [json!(0), json!(2), json!(OVER_U32)] {
        add(
            format!("schemaVersion {version}"),
            with_field(&base_document(), "schemaVersion", version),
        );
    }
    // 文書・設定の余分なフィールドと、段数の範囲
    add(
        "文書の余分なフィールド".into(),
        with_field(&base_document(), "extra", json!(1)),
    );
    let mut document = base_document();
    document["meta"]["extra"] = json!(1);
    add("meta の余分なフィールド".into(), document);
    let mut document = base_document();
    document["settings"]["page"]["extra"] = json!(1);
    add("settings.page の余分なフィールド".into(), document);
    let mut document = base_document();
    document["settings"]
        .as_object_mut()
        .expect("settings はオブジェクトのはず")
        .remove("math");
    add("settings.math の欠落".into(), document);
    let mut document = base_document();
    document["settings"]["math"]["extra"] = json!(1);
    add("settings.math の余分なフィールド".into(), document);
    let mut document = base_document();
    document["settings"]["math"]
        .as_object_mut()
        .expect("settings.math はオブジェクトのはず")
        .remove("trailingPunctuation");
    add("settings.math.trailingPunctuation の欠落".into(), document);
    for indent in [json!(null), json!(1)] {
        let mut document = base_document();
        document["settings"]["text"]["firstLineIndent"] = indent.clone();
        add(format!("settings.text.firstLineIndent {indent}"), document);
    }
    for columns in [json!(0), json!(OVER_U32)] {
        let mut document = base_document();
        document["settings"]["page"]["columns"] = columns.clone();
        add(format!("columns {columns}"), document);
    }

    // 既知のノードの余分なフィールドと、必須のフィールドの欠落
    for block in known_blocks() {
        add(
            format!("余分なフィールド: {block}"),
            with_block(&with_field(&block, "extra", json!(1))),
        );
        for key in required_keys(&block) {
            add(
                format!("{key} の欠落: {block}"),
                with_block(&without_field(&block, &key)),
            );
        }
    }
    for inline in known_inlines() {
        add(
            format!("余分なフィールド: {inline}"),
            with_inline(&with_field(&inline, "extra", json!(1))),
        );
        for key in required_keys(&inline) {
            add(
                format!("{key} の欠落: {inline}"),
                with_inline(&without_field(&inline, &key)),
            );
        }
    }
    let list = |item: Value| json!({ "type": "bulletList", "id": "l", "items": [item] });
    add(
        "リストの項目の余分なフィールド".into(),
        with_block(&list(json!({ "id": "i", "children": [], "extra": 1 }))),
    );
    add(
        "リストの項目の id の欠落".into(),
        with_block(&list(json!({ "children": [] }))),
    );
    add(
        "表のセルの余分なフィールド".into(),
        with_block(&table_with_cell(
            &json!({ "id": "c", "children": [], "extra": 1 }),
        )),
    );
    add(
        "表の行の余分なフィールド".into(),
        with_block(&json!({
            "type": "table", "id": "t",
            "rows": [{ "id": "r", "cells": [{ "id": "c", "children": [] }], "extra": 1 }]
        })),
    );

    // 値の範囲
    for level in [0, 7] {
        add(
            format!("見出しの level {level}"),
            with_block(&json!({ "type": "heading", "id": "h", "level": level, "children": [] })),
        );
    }
    add(
        "表の行が無い".into(),
        with_block(&json!({ "type": "table", "id": "t", "rows": [] })),
    );
    for key in ["colSpan", "rowSpan"] {
        for span in [json!(0), json!(OVER_U32)] {
            add(
                format!("{key} {span}"),
                with_block(&table_with_cell(&with_field(
                    &json!({ "id": "c", "children": [] }),
                    key,
                    span,
                ))),
            );
        }
    }
    for key in ["headerRows", "headerColumns"] {
        add(
            format!("{key} {OVER_U32}"),
            with_block(&with_field(
                &table_with_cell(&json!({ "id": "c", "children": [] })),
                key,
                json!(OVER_U32),
            )),
        );
    }
    add(
        "未知の数式の記法".into(),
        with_inline(&json!({ "type": "math", "id": "m", "syntax": "tex", "src": "" })),
    );
    add(
        "未知のマーク".into(),
        with_inline(&json!({ "type": "text", "text": "a", "marks": ["highlight"] })),
    );

    // 段落直下以外の別行数式と廃止された数式ノード（05 §2、ADR-0011）
    let display_math =
        json!({ "type": "math", "id": "m", "display": true, "syntax": "typst", "src": "x" });
    add(
        "表題の中の display: true".into(),
        with_block(&json!({ "type": "title", "id": "t", "children": [display_math.clone()] })),
    );
    add(
        "見出しの中の display: true".into(),
        with_block(
            &json!({ "type": "heading", "id": "h", "level": 1, "children": [display_math.clone()] }),
        ),
    );
    add(
        "図のキャプションの display: true".into(),
        with_block(
            &json!({ "type": "figure", "id": "f", "asset": "a", "caption": [display_math.clone()] }),
        ),
    );
    add(
        "脚注の中の display: true".into(),
        with_inline(&json!({ "type": "footnote", "content": [display_math.clone()] })),
    );
    add(
        "リンクの中の display: true".into(),
        with_inline(&json!({ "type": "link", "url": "u", "children": [display_math.clone()] })),
    );
    add(
        "プラグインのインラインの中の display: true".into(),
        with_inline(
            &json!({ "type": "pluginInline", "plugin": "p", "node": "n", "children": [display_math] }),
        ),
    );
    for deprecated in [
        json!({ "type": "mathBlock", "id": "m", "syntax": "typst", "src": "" }),
        json!({ "type": "mathInline", "syntax": "typst", "src": "" }),
    ] {
        add(
            format!("ブロックの位置の {deprecated}"),
            with_block(&deprecated),
        );
        add(
            format!("インラインの位置の {deprecated}"),
            with_inline(&deprecated),
        );
    }

    // 置く場所の違う既知の type（05 §2.1）
    for inline in known_inlines() {
        add(
            format!("ブロックの位置のインライン: {inline}"),
            with_block(&inline),
        );
    }
    for block in known_blocks() {
        add(
            format!("インラインの位置のブロック: {block}"),
            with_inline(&block),
        );
    }

    // オブジェクトでないノード、type が無いか文字列でないノード
    for node in [
        json!(42),
        json!("x"),
        json!(null),
        json!([]),
        json!({ "id": "p" }),
        json!({ "type": 1 }),
    ] {
        add(format!("ブロックの位置の {node}"), with_block(&node));
        add(format!("インラインの位置の {node}"), with_inline(&node));
    }
    cases
}

// `load` が拒否する文書は、Schema も拒否する
#[test]
fn json_schema_rejects_what_load_rejects() {
    let validator = validator();
    for (name, document) in invalid_documents() {
        let text = serde_json::to_string(&document).expect("JSON に変換できません");
        assert!(load(&text).is_err(), "load が読めてしまう: {name}");
        assert!(
            !validator.is_valid(&document),
            "Schema が通してしまう: {name}"
        );
    }
}

#[test]
fn document_id_matches_the_schema() {
    let validator = validator();
    let mut document = base_document();
    assert_accepted(&validator, &document);
    for value in [Value::Null, json!("0123456789abcdef0123456789abcdef")] {
        document["meta"]["docId"] = value;
        assert_accepted(&validator, &document);
    }
    for value in [
        "",
        " ",
        "0123456789abcdef0123456789abcde",
        "0123456789abcdef0123456789abcdef\n",
        "0123456789ABCDEF0123456789ABCDEF",
    ] {
        document["meta"]["docId"] = json!(value);
        assert!(load(&document.to_string()).is_err(), "{value:?}");
        assert!(!validator.is_valid(&document), "{value:?}");
    }
}

// 既知の食い違い: 整数のフィールドに小数の表記（`1.0`・`1e0`・`-0`）で書いた値は、JSON Schema では
// 整数として通る（Draft 2020-12 は値で判定し、JSON のデータモデルは `1` と `1.0` を区別しない）が、
// `load` は拒否する。Schema では表せないので 05 §4.2 に書き、食い違いが今のとおりであることをここで記録する
#[test]
fn integers_in_decimal_notation_pass_json_schema_but_not_load() {
    let validator = validator();
    let heading = with_block(&json!({ "type": "heading", "id": "h", "level": 1, "children": [] }));
    let table = with_block(&table_with_cell(&json!({ "id": "c", "children": [] })));
    let cases: [(&Value, &str, &str); 9] = [
        (
            &base_document(),
            r#""schemaVersion":1"#,
            r#""schemaVersion":1.0"#,
        ),
        (&heading, r#""level":1"#, r#""level":1.0"#),
        (&heading, r#""level":1"#, r#""level":1e0"#),
        (&base_document(), r#""columns":1"#, r#""columns":1.0"#),
        (&table, r#""id":"c","#, r#""id":"c","colSpan":1.0,"#),
        (&table, r#""id":"c","#, r#""id":"c","rowSpan":1e0,"#),
        (&table, r#""id":"t","#, r#""id":"t","headerRows":-0,"#),
        (&table, r#""id":"t","#, r#""id":"t","headerRows":0.0,"#),
        (&table, r#""id":"t","#, r#""id":"t","headerColumns":0.0,"#),
    ];
    for (document, from, to) in cases {
        let original = serde_json::to_string(document).expect("JSON に変換できません");
        assert!(original.contains(from), "{from} が無い: {original}");
        let text = original.replacen(from, to, 1);
        let value: Value = serde_json::from_str(&text).expect("JSON として読めるはず");
        assert!(validator.is_valid(&value), "Schema が拒否する: {to}");
        assert!(load(&text).is_err(), "load が読めてしまう: {to}");
    }
}

// 否定・肯定のテストに使う既知のノードの一覧が、既知の `type` を漏れなく含む
// （ノードを足したときに、ここへ足し忘れるとテストから漏れるため）
#[test]
fn test_node_lists_cover_every_known_type() {
    let types = |nodes: Vec<Value>| {
        let mut types: Vec<String> = nodes
            .iter()
            .map(|node| {
                node["type"]
                    .as_str()
                    .expect("type は文字列のはず")
                    .to_owned()
            })
            .collect();
        types.sort_unstable();
        types
    };
    let sorted = |list: &[&str]| {
        let mut list: Vec<String> = list.iter().map(|ty| (*ty).to_owned()).collect();
        list.sort_unstable();
        list
    };
    assert_eq!(types(known_blocks()), sorted(&KNOWN_BLOCK_TYPES));
    assert_eq!(types(known_inlines()), sorted(&KNOWN_INLINE_TYPES));
}

/// `load` も Schema も通すことを確かめる。
fn assert_accepted(validator: &Validator, document: &Value) {
    let text = serde_json::to_string(document).expect("JSON に変換できません");
    assert!(load(&text).is_ok(), "load が読めない: {text}");
    assert!(validator.is_valid(document), "Schema が拒否する: {text}");
}

// 未知の type のノードは、中身を問わず通す（05 §2.1）。入れ子の中でも同じ
#[test]
fn json_schema_accepts_unknown_nodes() {
    let validator = validator();
    let unknown_block =
        json!({ "type": "ext.sample.box", "zeta": { "type": "paragraph" }, "alpha": [1, null] });
    let unknown_inline = json!({ "type": "ext.sample.chip", "zeta": 1 });
    // 項目・行・セルは type を持たないので、listItem などは既知の type ではない（05 §2.1）
    let not_a_known_type = json!({ "type": "listItem", "id": "i", "children": [] });
    for document in [
        with_block(&unknown_block),
        with_block(&not_a_known_type),
        with_inline(&unknown_inline),
        with_block(&json!({ "type": "blockquote", "id": "q", "children": [unknown_block] })),
        with_block(&table_with_cell(
            &json!({ "id": "c", "children": [unknown_block] }),
        )),
        with_inline(&json!({ "type": "link", "url": "u", "children": [unknown_inline] })),
        with_block(
            &json!({ "type": "figure", "id": "f", "asset": "a", "caption": [unknown_inline] }),
        ),
    ] {
        assert_accepted(&validator, &document);
    }
}

// 既知のノードの最小の形と、u32 の上限の値は通す（否定のテストが、何でも拒否する Schema で通らないように）
#[test]
fn json_schema_accepts_known_nodes_and_bounds() {
    let validator = validator();
    for block in known_blocks() {
        assert_accepted(&validator, &with_block(&block));
    }
    for inline in known_inlines() {
        assert_accepted(&validator, &with_inline(&inline));
    }
    assert_accepted(
        &validator,
        &with_block(&table_with_cell(
            &json!({ "id": "c", "colSpan": u32::MAX, "children": [] }),
        )),
    );
    let mut document = base_document();
    document["settings"]["page"]["columns"] = json!(u32::MAX);
    assert_accepted(&validator, &document);

    // 段落の直下の display: true、非段落 6 コンテナの display: false、設定の新規項目
    assert_accepted(
        &validator,
        &with_inline(
            &json!({ "type": "math", "id": "m", "display": true, "syntax": "typst", "src": "x" }),
        ),
    );
    let inline_math =
        json!({ "type": "math", "id": "m", "display": false, "syntax": "typst", "src": "x" });
    for non_paragraph in [
        with_block(&json!({ "type": "title", "id": "t", "children": [inline_math.clone()] })),
        with_block(
            &json!({ "type": "heading", "id": "h", "level": 1, "children": [inline_math.clone()] }),
        ),
        with_block(
            &json!({ "type": "figure", "id": "f", "asset": "a", "caption": [inline_math.clone()] }),
        ),
        with_inline(&json!({ "type": "footnote", "content": [inline_math.clone()] })),
        with_inline(
            &json!({ "type": "link", "url": "https://typst.app", "children": [inline_math.clone()] }),
        ),
        with_inline(
            &json!({ "type": "pluginInline", "plugin": "p", "node": "n", "children": [inline_math] }),
        ),
    ] {
        assert_accepted(&validator, &non_paragraph);
    }
    let mut with_settings = base_document();
    with_settings["settings"]["text"]["firstLineIndent"] = json!("1em");
    with_settings["settings"]["math"]["trailingPunctuation"] = json!([]);
    assert_accepted(&validator, &with_settings);
}
