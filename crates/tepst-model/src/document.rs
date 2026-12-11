// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#20)

//! 文書の型（`docs/05_document_model.md` §2）。
//!
//! ノードの型は `node`、`meta`・`settings` の型は `settings` に置く。

use serde::{Deserialize, Serialize};

use crate::migration::CURRENT_SCHEMA_VERSION;
use crate::node::BlockNode;
use crate::settings::{DocumentMeta, DocumentSettings};

/// 文書。独自 AST のルートで、保存の単位になる。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(rename = "TepstDocument"))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct Document {
    /// スキーマの版。読み込み時にこの版から最新版までマイグレーションする（05 §3）。
    // 公開する Schema は今の版の文書だけを表す。新しい版は `load` が UnsupportedSchema にする
    #[cfg_attr(
        feature = "json-schema",
        schemars(
            range(min = 1, max = CURRENT_SCHEMA_VERSION),
            description = "スキーマの版。この JSON Schema は今の版の文書を表す。"
        )
    )]
    pub schema_version: u32,
    /// 文書のメタ情報。
    pub meta: DocumentMeta,
    /// 文書設定。
    pub settings: DocumentSettings,
    /// ブロックの並び。
    pub body: Vec<BlockNode>,
}

impl Document {
    /// 最新のスキーマ版と既定の文書設定で文書を作る。
    #[must_use]
    pub fn new(meta: DocumentMeta, body: Vec<BlockNode>) -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            meta,
            settings: DocumentSettings::default(),
            body,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::node::{InlineNode, ParagraphBlock};

    fn sample_meta() -> DocumentMeta {
        DocumentMeta::new("2026-10-30T02:00:00Z", "tepst/1.0.0")
    }

    fn sample() -> Document {
        Document::new(
            sample_meta(),
            vec![BlockNode::Paragraph(ParagraphBlock {
                id: "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d".into(),
                align: None,
                children: vec![
                    InlineNode::Text {
                        text: "Typst で".into(),
                        marks: vec![],
                    },
                    InlineNode::Text {
                        text: "組版する。".into(),
                        marks: vec![],
                    },
                ],
            })],
        )
    }

    fn sample_json() -> serde_json::Value {
        json!({
            "schemaVersion": 1,
            "meta": sample_meta(),
            "settings": DocumentSettings::default(),
            "body": [
                {
                    "type": "paragraph",
                    "id": "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d",
                    "children": [
                        { "type": "text", "text": "Typst で" },
                        { "type": "text", "text": "組版する。" }
                    ]
                }
            ]
        })
    }

    #[test]
    fn serializes_to_camel_case_json() {
        assert_eq!(serde_json::to_value(sample()).unwrap(), sample_json());
    }

    #[test]
    fn deserializes_from_json() {
        let doc: Document = serde_json::from_value(sample_json()).unwrap();
        assert_eq!(doc, sample());
    }

    #[test]
    fn round_trips_through_json_string() {
        let text = serde_json::to_string(&sample()).unwrap();
        let doc: Document = serde_json::from_str(&text).unwrap();
        assert_eq!(doc, sample());
    }

    #[test]
    fn round_trips_empty_body_and_empty_paragraph() {
        let doc = Document::new(
            sample_meta(),
            vec![BlockNode::Paragraph(ParagraphBlock {
                id: "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7e".into(),
                align: None,
                children: vec![],
            })],
        );
        let value = serde_json::to_value(&doc).unwrap();
        assert_eq!(serde_json::from_value::<Document>(value).unwrap(), doc);

        let empty = Document::new(sample_meta(), vec![]);
        let value = serde_json::to_value(&empty).unwrap();
        assert_eq!(value["body"], json!([]));
        assert_eq!(serde_json::from_value::<Document>(value).unwrap(), empty);
    }

    // 知らないフィールドは黙って捨てずにエラーにする（10 §2.4）
    #[test]
    fn rejects_unknown_fields() {
        let mut root = sample_json();
        root["extra"] = json!(1);
        assert!(serde_json::from_value::<Document>(root).is_err());

        let mut paragraph = sample_json();
        paragraph["body"][0]["extra"] = json!(1);
        assert!(serde_json::from_value::<Document>(paragraph).is_err());

        let mut text = sample_json();
        text["body"][0]["children"][0]["extra"] = json!(1);
        assert!(serde_json::from_value::<Document>(text).is_err());
    }

    #[test]
    fn rejects_missing_block_id() {
        let mut value = sample_json();
        value["body"][0].as_object_mut().unwrap().remove("id");
        assert!(serde_json::from_value::<Document>(value).is_err());
    }

    #[test]
    fn keeps_unknown_nodes_as_they_are() {
        let block = json!({ "type": "ext.sample.box", "zeta": 1, "alpha": { "z": [], "a": null } });
        let inline = json!({ "type": "ext.sample.chip", "label": "x" });
        let mut value = sample_json();
        value["body"][0]["children"][1] = inline.clone();
        value["body"].as_array_mut().unwrap().push(block.clone());

        let doc: Document = serde_json::from_value(value.clone()).unwrap();

        let [BlockNode::Paragraph(paragraph), last] = doc.body.as_slice() else {
            panic!("段落と未知のブロックのはず: {doc:?}");
        };
        assert_eq!(paragraph.children[1], InlineNode::Unknown(inline));
        assert_eq!(*last, BlockNode::Unknown(block));
        // `Value` の比較はキーの順序を見ないので、文字列で比べる
        assert_eq!(
            serde_json::to_string(&doc).unwrap(),
            serde_json::to_string(&value).unwrap()
        );
    }

    // 既知の `type` で壊れているノードは Unknown に落とさない（05 §2.1）
    #[test]
    fn rejects_broken_known_nodes() {
        let mut no_children = sample_json();
        no_children["body"][0]
            .as_object_mut()
            .unwrap()
            .remove("children");
        assert!(serde_json::from_value::<Document>(no_children).is_err());

        let mut bad_children = sample_json();
        bad_children["body"][0]["children"] = json!("文字列");
        assert!(serde_json::from_value::<Document>(bad_children).is_err());

        let mut bad_text = sample_json();
        bad_text["body"][0]["children"][0]["text"] = json!(1);
        assert!(serde_json::from_value::<Document>(bad_text).is_err());
    }

    #[test]
    fn rejects_nodes_without_string_type() {
        for broken in [
            json!({ "id": "x" }),
            json!({ "type": 1 }),
            json!({ "type": null }),
            json!("paragraph"),
            json!(null),
        ] {
            let mut block = sample_json();
            block["body"][0] = broken.clone();
            assert!(
                serde_json::from_value::<Document>(block).is_err(),
                "{broken}"
            );

            let mut inline = sample_json();
            inline["body"][0]["children"][0] = broken.clone();
            assert!(
                serde_json::from_value::<Document>(inline).is_err(),
                "{broken}"
            );
        }
    }

    // 大文字と小文字を区別する。既知の名前に似た type も Unknown にする
    #[test]
    fn type_names_are_case_sensitive() {
        let mut value = sample_json();
        value["body"][0]["type"] = json!("Paragraph");
        let doc: Document = serde_json::from_value(value).unwrap();
        assert!(matches!(doc.body[0], BlockNode::Unknown(_)));
    }
}
