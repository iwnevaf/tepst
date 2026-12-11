// 初版: Claude Code / claude-opus-5-5 / 2026-11-02 (#100)

//! 文書のメタ情報と文書設定（`docs/05_document_model.md` §2）。
//!
//! スキーマの数値は整数だけにする（05 §4.2）。`size`・`margin` など単位の付く値は文字列で持つ。
//! ここでは値を読み書きするだけで、組版への反映は `tepst-convert` が担当する（#107）。

use std::num::NonZeroU32;

use serde::{Deserialize, Serialize};

/// `settings.text.font` の既定値。欧文は XITS、和文は Noto Serif JP（Q-05。iwnevaf 決定 / 2026-11-03 / 会話、#5）。
///
/// どちらも同梱フォントである（`resources/fonts/`。03 §3.3）。文書で指定されたフォントが無いときも、
/// `tepst-convert` がこの並びで補う（03 §2.9）。
pub const DEFAULT_TEXT_FONTS: &[&str] = &["XITS", "Noto Serif JP"];

/// `settings.math.trailingPunctuation` の既定値（ADR-0011）。
pub const DEFAULT_MATH_TRAILING_PUNCTUATION: &[&str] = &[",", "."];

/// `meta.lang` と `settings.text.lang` の既定値。
const DEFAULT_LANG: &str = "ja";

/// 文書の永続 ID。小文字の 16 進数 32 桁で保持する。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(try_from = "String")]
pub struct DocumentId(String);

impl DocumentId {
    /// 呼び出し側が取得した 16 バイトの乱数から ID を作る。
    #[must_use]
    pub fn from_random_bytes(bytes: [u8; 16]) -> Self {
        Self(format!("{:032x}", u128::from_be_bytes(bytes)))
    }

    /// 保存や PDF 出力に使う文字列表記。
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for DocumentId {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.len() == 32
            && value
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        {
            Ok(Self(value))
        } else {
            Err("meta.docId は小文字の 16 進数 32 桁でなければなりません")
        }
    }
}

/// 文書のメタ情報。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct DocumentMeta {
    /// 文書の永続 ID。未割り当ての文書でも読み込めるようにする（05 §4.3）。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(as = "Option<String>", optional))]
    #[cfg_attr(
        feature = "json-schema",
        schemars(
            with = "Option<String>",
            length(max = 32),
            regex(pattern = "^[0-9a-f]{32}$")
        )
    )]
    pub doc_id: Option<DocumentId>,
    /// 題名。
    pub title: String,
    /// 著者。
    pub author: String,
    /// 文書の言語。
    pub lang: String,
    /// 作成日時（RFC 3339 の UTC）。
    pub created_at: String,
    /// 更新日時（RFC 3339 の UTC）。パッケージ形式だけが持ち、フォルダ形式では持たない（05 §4.1）。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub updated_at: Option<String>,
    /// 文書を作ったソフトと版（`tepst/1.0.0` など）。文書を作ったときに書き、保存では書き換えない（05 §2）。
    pub generator: String,
}

impl DocumentMeta {
    /// 題名と著者が空のメタ情報を作る。
    ///
    /// `tepst-model` は時刻を取得できない（02 §8 の 1）ので、作成日時は呼び出し側が渡す。
    #[must_use]
    pub fn new(created_at: impl Into<String>, generator: impl Into<String>) -> Self {
        Self {
            doc_id: None,
            title: String::new(),
            author: String::new(),
            lang: DEFAULT_LANG.to_owned(),
            created_at: created_at.into(),
            updated_at: None,
            generator: generator.into(),
        }
    }
}

/// 文書設定。既定値は 05 §2 の例と同じである。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct DocumentSettings {
    /// ページの設定。
    pub page: PageSettings,
    /// 文字の設定。
    pub text: TextSettings,
    /// 見出しの設定。
    pub heading: HeadingSettings,
    /// 数式の設定。
    pub math: MathSettings,
    /// テンプレートの名前。
    pub template: String,
    /// 使うプラグインと版。
    pub plugins: Vec<PluginRef>,
}

impl Default for DocumentSettings {
    fn default() -> Self {
        Self {
            page: PageSettings {
                paper: "a4".to_owned(),
                orientation: PageOrientation::Portrait,
                margin: PageMargin {
                    top: "25mm".to_owned(),
                    bottom: "25mm".to_owned(),
                    left: "20mm".to_owned(),
                    right: "20mm".to_owned(),
                },
                columns: NonZeroU32::MIN,
            },
            text: TextSettings {
                font: DEFAULT_TEXT_FONTS
                    .iter()
                    .map(|&font| font.to_owned())
                    .collect(),
                size: "10.5pt".to_owned(),
                lang: DEFAULT_LANG.to_owned(),
                leading: "1.0em".to_owned(),
                justify: true,
                first_line_indent: None,
            },
            heading: HeadingSettings {
                numbering: Some("1.1".to_owned()),
            },
            math: MathSettings {
                trailing_punctuation: DEFAULT_MATH_TRAILING_PUNCTUATION
                    .iter()
                    .map(|&punctuation| punctuation.to_owned())
                    .collect(),
            },
            template: "default".to_owned(),
            plugins: Vec::new(),
        }
    }
}

/// ページの設定。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct PageSettings {
    /// 用紙（`a4` など）。Typst の用紙名をそのまま持つ。
    pub paper: String,
    /// 用紙の向き。
    pub orientation: PageOrientation,
    /// 余白。
    pub margin: PageMargin,
    /// 段組の段数（1 以上）。
    #[cfg_attr(feature = "json-schema", schemars(range(min = 1, max = u32::MAX)))]
    pub columns: NonZeroU32,
}

/// 用紙の向き。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub enum PageOrientation {
    /// 縦。
    Portrait,
    /// 横。
    Landscape,
}

/// 余白。どの値も単位の付いた文字列（`25mm` など）で持つ。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct PageMargin {
    /// 上。
    pub top: String,
    /// 下。
    pub bottom: String,
    /// 左。
    pub left: String,
    /// 右。
    pub right: String,
}

/// 文字の設定。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct TextSettings {
    /// フォント名の並び。先頭から順に使う。
    pub font: Vec<String>,
    /// 文字の大きさ（`10.5pt` など）。
    pub size: String,
    /// 組版の言語。
    pub lang: String,
    /// 行間（`1.0em` など）。
    pub leading: String,
    /// 両端揃えにするか。
    pub justify: bool,
    /// 段落の字下げの量（`1em` など）。省略すると字下げをしない。`null` は誤り（05 §2、ADR-0011）。
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_first_line_indent"
    )]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    #[cfg_attr(feature = "json-schema", schemars(with = "String"))]
    pub first_line_indent: Option<String>,
}

/// `text.firstLineIndent` を読む。キーがあれば文字列でなければならない（`null` は誤り。値の検査は変換で行う）。
fn deserialize_first_line_indent<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    String::deserialize(deserializer).map(Some)
}

/// 見出しの設定。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct HeadingSettings {
    /// 見出しの番号の形式（`1.1` など。Typst の番号の形式）。無ければ番号を付けない。`null` と空文字列は誤り。
    // `settings` の項目はすべて必須だが、これだけは省略を「番号なし」とする（iwnevaf 決定 / 2026-11-03 / 会話、#107）
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_numbering"
    )]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    #[cfg_attr(feature = "json-schema", schemars(with = "String", length(min = 1)))]
    pub numbering: Option<String>,
}

/// 数式の設定（05 §2、ADR-0011）。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct MathSettings {
    /// 別行数式の直後から式の内側へ移す句読点の並び。空の並びは「移さない」。値の検査は変換で行う。
    pub trailing_punctuation: Vec<String>,
}

/// `heading.numbering` を読む。キーがあれば空でない文字列でなければならない（`null` と `""` は誤り）。
fn deserialize_numbering<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let numbering = String::deserialize(deserializer)?;
    if numbering.is_empty() {
        return Err(serde::de::Error::custom(
            "heading.numbering は空にできません（番号なしはキーを省く）",
        ));
    }
    Ok(Some(numbering))
}

/// 文書が使うプラグインと版。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct PluginRef {
    /// プラグイン ID。
    pub id: String,
    /// プラグインの版。
    pub version: String,
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::{Document, load};

    const FIXTURE: &str = include_str!("../tests/fixtures/v1/settings.json");

    fn fixture() -> Value {
        serde_json::from_str(FIXTURE).unwrap()
    }

    fn is_rejected(value: Value) -> bool {
        serde_json::from_value::<Document>(value).is_err()
    }

    /// `/` で区切った位置の値を返す。
    fn at<'a>(root: &'a mut Value, path: &str) -> &'a mut Value {
        path.split('/')
            .filter(|segment| !segment.is_empty())
            .fold(root, |value, segment| &mut value[segment])
    }

    #[test]
    fn default_settings_match_schema_example() {
        // `Value` の比較はキーの順序を見ないので、文字列で比べる（05 §4.2）
        let expected = json!({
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
        });
        assert_eq!(
            serde_json::to_string(&DocumentSettings::default()).unwrap(),
            expected.to_string()
        );
    }

    #[test]
    fn meta_writes_keys_in_schema_order() {
        let mut meta = DocumentMeta::new("2026-10-30T02:00:00Z", "tepst/1.0.0");
        meta.title = "題".into();
        meta.updated_at = Some("2026-10-30T02:10:00Z".into());
        let expected = json!({
            "title": "題",
            "author": "",
            "lang": "ja",
            "createdAt": "2026-10-30T02:00:00Z",
            "updatedAt": "2026-10-30T02:10:00Z",
            "generator": "tepst/1.0.0"
        });
        assert_eq!(serde_json::to_string(&meta).unwrap(), expected.to_string());
    }

    // フォルダ形式の文書は updatedAt を持たない（05 §4.1）
    #[test]
    fn updated_at_is_optional_and_omitted_when_absent() {
        let mut value = fixture();
        value["meta"]
            .as_object_mut()
            .unwrap()
            .shift_remove("updatedAt");

        let doc: Document = serde_json::from_value(value.clone()).unwrap();

        assert_eq!(doc.meta.updated_at, None);
        assert_eq!(serde_json::to_string(&doc).unwrap(), value.to_string());
    }

    #[test]
    fn round_trips_every_field_of_fixture() {
        let doc = load(FIXTURE).unwrap();

        assert_eq!(doc.meta.title, "標本");
        assert_eq!(doc.meta.updated_at.as_deref(), Some("2026-10-30T02:10:00Z"));
        assert_eq!(doc.settings.page.orientation, PageOrientation::Landscape);
        assert_eq!(doc.settings.page.columns.get(), 2);
        assert_eq!(doc.settings.text.first_line_indent.as_deref(), Some("1em"));
        assert_eq!(doc.settings.math.trailing_punctuation, [";", "。"]);
        assert_eq!(
            doc.settings.plugins,
            vec![PluginRef {
                id: "theorem-box".into(),
                version: "1.2.0".into()
            }]
        );
        assert_eq!(serde_json::to_string(&doc).unwrap(), fixture().to_string());
    }

    // `updatedAt` のほかに省略できる項目は無い（05 §2。`heading.numbering` と `text.firstLineIndent` は別テスト）
    #[test]
    fn rejects_missing_fields() {
        for (parent, key) in [
            ("", "meta"),
            ("meta", "title"),
            ("meta", "author"),
            ("meta", "lang"),
            ("meta", "createdAt"),
            ("meta", "generator"),
            ("", "settings"),
            ("settings", "page"),
            ("settings/page", "paper"),
            ("settings/page", "orientation"),
            ("settings/page", "margin"),
            ("settings/page/margin", "top"),
            ("settings/page/margin", "bottom"),
            ("settings/page/margin", "left"),
            ("settings/page/margin", "right"),
            ("settings/page", "columns"),
            ("settings", "text"),
            ("settings/text", "font"),
            ("settings/text", "size"),
            ("settings/text", "lang"),
            ("settings/text", "leading"),
            ("settings/text", "justify"),
            ("settings", "heading"),
            ("settings", "math"),
            ("settings/math", "trailingPunctuation"),
            ("settings", "template"),
            ("settings", "plugins"),
        ] {
            let mut value = fixture();
            let removed = at(&mut value, parent)
                .as_object_mut()
                .unwrap()
                .shift_remove(key);
            assert!(removed.is_some(), "{parent}/{key}");
            assert!(is_rejected(value), "{parent}/{key}");
        }
    }

    #[test]
    fn rejects_unknown_fields() {
        for path in [
            "meta",
            "settings",
            "settings/page",
            "settings/page/margin",
            "settings/text",
            "settings/heading",
            "settings/math",
        ] {
            let mut value = fixture();
            at(&mut value, path)["extra"] = json!(1);
            assert!(is_rejected(value), "{path}");
        }

        let mut plugin = fixture();
        plugin["settings"]["plugins"][0]["extra"] = json!(1);
        assert!(is_rejected(plugin));
    }

    // 段数は 1 以上の整数だけを受け付ける（05 §4.2）
    #[test]
    fn rejects_non_integer_or_zero_columns() {
        for columns in [json!(0), json!(-1), json!(1.5), json!(1.0), json!("1")] {
            let mut value = fixture();
            value["settings"]["page"]["columns"] = columns.clone();
            assert!(is_rejected(value), "{columns}");
        }
    }

    // 小数になる値は文字列で持ち、数値を受け付けない（05 §4.2）
    #[test]
    fn rejects_numbers_for_string_values() {
        for path in [
            "settings/text/size",
            "settings/text/leading",
            "settings/page/margin/top",
        ] {
            let mut value = fixture();
            *at(&mut value, path) = json!(10.5);
            assert!(is_rejected(value), "{path}");
        }
    }

    // 見出しの番号は省略でき、省略が「番号なし」になる（iwnevaf 決定 / 2026-11-03 / 会話、#107）
    #[test]
    fn heading_numbering_is_optional() {
        let mut value = fixture();
        value["settings"]["heading"]
            .as_object_mut()
            .unwrap()
            .shift_remove("numbering");

        let doc: Document = serde_json::from_value(value.clone()).unwrap();

        assert_eq!(doc.settings.heading.numbering, None);
        assert_eq!(serde_json::to_string(&doc).unwrap(), value.to_string());
    }

    // 番号なしは省略だけで表し、`null` と空文字列は読み込みエラーにする（#107）
    #[test]
    fn rejects_null_or_empty_heading_numbering() {
        for numbering in [json!(null), json!(""), json!(1)] {
            let mut value = fixture();
            value["settings"]["heading"]["numbering"] = numbering.clone();
            assert!(is_rejected(value), "{numbering}");
        }
    }

    #[test]
    fn rejects_unknown_orientation() {
        let mut value = fixture();
        value["settings"]["page"]["orientation"] = json!("Portrait");
        assert!(is_rejected(value));
    }

    // 字下げは省略すると無しになり、`null` は読み込みエラーにする（値の検査は変換で行う。05 §2、ADR-0011）
    #[test]
    fn first_line_indent_is_optional_and_rejects_null() {
        let mut omitted = fixture();
        omitted["settings"]["text"]
            .as_object_mut()
            .unwrap()
            .shift_remove("firstLineIndent");
        let doc: Document = serde_json::from_value(omitted.clone()).unwrap();
        assert_eq!(doc.settings.text.first_line_indent, None);
        assert_eq!(serde_json::to_string(&doc).unwrap(), omitted.to_string());

        for bad in [json!(null), json!(1), json!(false)] {
            let mut value = fixture();
            value["settings"]["text"]["firstLineIndent"] = bad.clone();
            assert!(is_rejected(value), "{bad}");
        }
    }

    #[test]
    fn trailing_punctuation_allows_empty_array_and_rejects_non_strings() {
        let mut empty = fixture();
        empty["settings"]["math"]["trailingPunctuation"] = json!([]);
        let doc: Document = serde_json::from_value(empty.clone()).unwrap();
        assert_eq!(doc.settings.math.trailing_punctuation, Vec::<String>::new());
        assert_eq!(serde_json::to_string(&doc).unwrap(), empty.to_string());

        for bad in [json!(null), json!(","), json!([1])] {
            let mut value = fixture();
            value["settings"]["math"]["trailingPunctuation"] = bad.clone();
            assert!(is_rejected(value), "{bad}");
        }
    }
}
