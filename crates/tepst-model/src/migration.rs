// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#20)

//! スキーマ版の確認とマイグレーション（`docs/05_document_model.md` §3）。
//!
//! 版は 1 だけなので、マイグレーションの関数はまだ無い。版 2 を作るときに、
//! `serde_json::Value` から `Value` への変換関数の表を追加し、`load` から順に適用する。

use crate::document::Document;
use crate::error::TepstError;

/// このエンジンが読み書きするスキーマの最新版。
pub const CURRENT_SCHEMA_VERSION: u32 = 1;

/// 文書の JSON を読み込む。
///
/// スキーマ版を確かめてから型に読み込む。
///
/// # Errors
///
/// - JSON が壊れている、`schemaVersion` が無い・1 未満・整数でない、型に合わない場合は
///   [`TepstError::InvalidDocument`]。
/// - `schemaVersion` が [`CURRENT_SCHEMA_VERSION`] より大きい場合は [`TepstError::UnsupportedSchema`]。
pub fn load(json: &str) -> Result<Document, TepstError> {
    load_value(serde_json::from_str(json)?)
}

/// 解析した JSON の値から文書を読み込む。[`load`] の解析より後の部分である。
///
/// 解析のエラーを [`load`] と別に扱いたい呼び出し側（`write_canonical`）のために分けてある。
pub(crate) fn load_value(value: serde_json::Value) -> Result<Document, TepstError> {
    let (_, value) = migrate(value)?;
    Ok(serde_json::from_value(value)?)
}

/// 版を確かめ、最新版までマイグレーションする。戻り値は、ファイルに書かれていた版と、最新版にした値である。
///
/// [`load`] と [`open_document`](crate::open_document) が共通に使う（05 §4.3。解析からマイグレーションまでは
/// 共通にする）。
pub(crate) fn migrate(value: serde_json::Value) -> Result<(u32, serde_json::Value), TepstError> {
    let version = value
        .get("schemaVersion")
        .and_then(serde_json::Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .filter(|&n| n >= 1)
        .ok_or_else(|| TepstError::InvalidDocument {
            message: "schemaVersion が正しくありません".into(),
        })?;
    if version > CURRENT_SCHEMA_VERSION {
        return Err(TepstError::UnsupportedSchema {
            found: version,
            max: CURRENT_SCHEMA_VERSION,
        });
    }
    // 版 2 を作るときに、ここで `version` から最新版まで順に変換する（05 §3）
    Ok((version, value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::node::{BlockNode, InlineNode};

    #[test]
    fn loads_current_version_fixture() {
        let doc = load(include_str!("../tests/fixtures/v1/paragraph.json")).unwrap();
        assert_eq!(doc.schema_version, CURRENT_SCHEMA_VERSION);
        let [BlockNode::Paragraph(paragraph)] = doc.body.as_slice() else {
            panic!("段落が 1 つだけのはず: {doc:?}");
        };
        assert_eq!(paragraph.id, "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d");
        assert_eq!(
            paragraph.children,
            vec![InlineNode::Text {
                text: "こんにちは、Tepst。".into(),
                marks: vec![],
            }]
        );
    }

    // 未知のノードは読み込み → 書き出しで変わらない（キーの順序も保つ。05 §2.1）
    #[test]
    fn round_trips_unknown_nodes_fixture() {
        let json = include_str!("../tests/fixtures/v1/unknown-nodes.json");
        let doc = load(json).unwrap();
        let original: serde_json::Value = serde_json::from_str(json).unwrap();
        let written = serde_json::to_string(&doc).unwrap();
        assert_eq!(written, serde_json::to_string(&original).unwrap());
        // 上の比較は両辺が同じ Map を通るので、順序は元の文字列で確かめる（`preserve_order` が無いと落ちる）
        assert!(written.contains(r#""zeta":"z","alpha":"a""#), "{written}");
    }

    // 既知のノードは読み込み → 書き出しで変わらない（既定値のキーを足さず、キーの順序を保つ。05 §4.2）
    #[test]
    fn round_trips_text_nodes_fixture() {
        let json = include_str!("../tests/fixtures/v1/text-nodes.json");
        let doc = load(json).unwrap();
        let original: serde_json::Value = serde_json::from_str(json).unwrap();
        assert_eq!(
            serde_json::to_string(&doc).unwrap(),
            serde_json::to_string(&original).unwrap()
        );
    }

    // 数式・図・表も読み込み → 書き出しで変わらない（数式の src は書かれたまま。ADR-0004）
    #[test]
    fn round_trips_math_figure_table_fixture() {
        let json = include_str!("../tests/fixtures/v1/math-figure-table.json");
        let doc = load(json).unwrap();
        let original: serde_json::Value = serde_json::from_str(json).unwrap();
        assert_eq!(
            serde_json::to_string(&doc).unwrap(),
            serde_json::to_string(&original).unwrap()
        );
        assert!(
            doc.body
                .iter()
                .all(|block| !matches!(block, BlockNode::Unknown(_)))
        );
    }

    #[test]
    fn rejects_newer_version() {
        let err = load(r#"{ "schemaVersion": 2, "body": [] }"#).unwrap_err();
        assert_eq!(
            err,
            TepstError::UnsupportedSchema {
                found: 2,
                max: CURRENT_SCHEMA_VERSION
            }
        );
    }

    #[test]
    fn rejects_invalid_schema_version() {
        for json in [
            r#"{ "body": [] }"#,
            r#"{ "schemaVersion": 0, "body": [] }"#,
            r#"{ "schemaVersion": -1, "body": [] }"#,
            r#"{ "schemaVersion": 1.5, "body": [] }"#,
            r#"{ "schemaVersion": "1", "body": [] }"#,
            r#"{ "schemaVersion": 4294967296, "body": [] }"#,
            "[]",
        ] {
            assert!(
                matches!(load(json), Err(TepstError::InvalidDocument { .. })),
                "{json}"
            );
        }
    }

    #[test]
    fn rejects_broken_json_and_mismatched_types() {
        assert!(matches!(load("{"), Err(TepstError::InvalidDocument { .. })));

        let mut value: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/v1/paragraph.json")).unwrap();
        value["body"] = serde_json::json!([{ "type": "paragraph" }]);
        assert!(matches!(
            load(&value.to_string()),
            Err(TepstError::InvalidDocument { .. })
        ));
    }
}
