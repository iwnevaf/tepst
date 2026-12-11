// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#104)

//! ファイルを開くときの読み込み（`docs/05_document_model.md` §4.3・§4.4）。
//!
//! [`load`](crate::load) はプレビューのたびにも呼ばれ、結果を保持しないので `id` を検査しない。
//! ファイルを開くときだけ [`open_document`] を通し、`id` の検査と修復、外部ツールの検知をする。

use std::collections::BTreeSet;

use serde::Serialize;
use serde_json::{Map, Value};

use crate::CURRENT_SCHEMA_VERSION;
use crate::block_id::{self, IdSource};
use crate::canonical::{DocumentFormat, write_canonical};
use crate::document::Document;
use crate::error::TepstError;
use crate::migration::migrate;
use crate::node::is_known_block_type;
use crate::settings::DocumentId;

/// 新しい `id` が既にある `id` と重なったときに、作り直す回数の上限。
///
/// 一様な乱数なら重なること自体がほぼ無い（05 §4.3）。上限は、壊れた生成器で止まらなくなるのを防ぐためである。
const MAX_ID_ATTEMPTS: u32 = 16;

/// 開いた文書と、外部ツールの検知の結果（05 §4.3）。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct OpenedDocument {
    /// 開いた文書。`id` は修復し、欠けていた `meta.docId` は補ってある。変更は保存するまでファイルに反映されず、
    /// 文書を未保存の状態にもしない（05 §4.3）。
    pub document: Document,
    /// 外部ツールの印。
    pub signs: ExternalToolSigns,
}

/// ファイルを開いたときに見つけた、外部ツールの印（05 §4.4）。
///
/// どれか 1 つでもあれば（[`ExternalToolSigns::is_detected`]）、開いたときに 1 回だけ、作業を止めない形で
/// 通知する。`id` を振り直したときは、書き出しも元のファイルと必ず違うので、`canonical` も
/// [`CanonicalMatch::Mismatched`] になる。
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct ExternalToolSigns {
    /// ファイルの先頭に BOM があった。
    pub has_bom: bool,
    /// 印のない UUID（v4 なども含む）だったので振り直した `id` の数。
    pub unmarked_ids: u32,
    /// 無いか、UUID の形式でなかったので振り直した `id` の数。
    pub invalid_ids: u32,
    /// 前のブロックと重複していたので振り直した `id` の数。
    pub duplicate_ids: u32,
    /// 正規形の照合の結果。
    pub canonical: CanonicalMatch,
    /// 外部ツールの印が 1 つでもあるか（[`ExternalToolSigns::is_detected`] の結果）。TS で判定を書き直さずに済むように載せる。
    pub detected: bool,
}

impl ExternalToolSigns {
    /// 外部ツールの印が 1 つでもあるか。
    #[must_use]
    pub const fn is_detected(&self) -> bool {
        self.has_bom
            || self.unmarked_ids > 0
            || self.invalid_ids > 0
            || self.duplicate_ids > 0
            || matches!(self.canonical, CanonicalMatch::Mismatched)
    }

    /// 振り直した `id` の数。
    #[must_use]
    pub const fn reassigned_ids(&self) -> u32 {
        self.unmarked_ids
            .saturating_add(self.invalid_ids)
            .saturating_add(self.duplicate_ids)
    }
}

/// 正規形の照合（05 §4.4）の結果。
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub enum CanonicalMatch {
    /// 正規形の書き出しと一致した。
    Matched,
    /// 正規形の書き出しと違った（外部ツールの印）。
    Mismatched,
    /// `schemaVersion` が古いので照合しなかった（書き出すと必ず形が変わるため）。
    Skipped,
}

/// ファイルを開くときに文書を読み込む（05 §4.3）。
///
/// BOM の除去 → 解析 → 版の確認 → マイグレーション → `id` の検査と修復 → [`load`](crate::load) と同じ
/// 厳格な読み込み → 正規形の照合（05 §4.4） → 欠けている `meta.docId` の割り当ての順に処理する。
/// `format` は照合に使う（フォルダ形式では `meta.updatedAt` を比べない）。
///
/// `id` の検査は `body` の中のブロック（引用・リスト・表のセル・`pluginBlock` の入れ子）、
/// リストの項目・表の行・表のセル、および数式（`math`。見出し・図のキャプション・脚注・リンク・
/// `pluginInline` の入れ子を含む）の `id` を文書の順にたどり、すべて同じ名前空間で重複を数える。
/// 未知のノードは中も含めて検査も修復もしない。
///
/// | ファイルの内容 | 動作 |
/// |---|---|
/// | 印のある UUID | そのまま使う |
/// | 印のない UUID（v4 なども含む） | 新しい `id` を振り、[`ExternalToolSigns::unmarked_ids`] に数える |
/// | `id` が無い、UUID の形式でない（大文字の表記も含む） | 新しい `id` を振り、[`ExternalToolSigns::invalid_ids`] に数える |
/// | 同じ `id` が重複している | 先頭のブロックを残し、以降を振り直して [`ExternalToolSigns::duplicate_ids`] に数える |
///
/// 新しい `id` は、ファイルの中の印のある `id` とも、それまでに振った `id` とも重ならないものにする。
///
/// # Errors
///
/// - JSON が壊れている、`schemaVersion` が正しくない、修復の後の文書が型に合わない場合は
///   [`TepstError::InvalidDocument`]（[`load`](crate::load) と同じ）。
/// - `schemaVersion` が新しすぎる場合は [`TepstError::UnsupportedSchema`]。
/// - `ids` が乱数を得られなかった、または重ならない `id` を作れなかった場合は [`TepstError::Internal`]。
pub fn open_document(
    text: &str,
    format: DocumentFormat,
    ids: &mut dyn IdSource,
) -> Result<OpenedDocument, TepstError> {
    // `serde_json` は BOM 付きの文字列を読めないので、解析の前に取り除く
    let (text, has_bom) = match text.strip_prefix('\u{feff}') {
        Some(rest) => (rest, true),
        None => (text, false),
    };
    let (file_version, mut value) = migrate(serde_json::from_str(text)?)?;
    let mut signs = ExternalToolSigns {
        has_bom,
        unmarked_ids: 0,
        invalid_ids: 0,
        duplicate_ids: 0,
        canonical: CanonicalMatch::Skipped,
        detected: false,
    };
    if let Some(body) = value.get_mut("body") {
        repair_ids(body, ids, &mut signs)?;
    }
    let mut document: Document = serde_json::from_value(value)?;
    signs.canonical = match_canonical(text, file_version, &document, format);
    // 旧ファイルへの docId の割り当ては、外部ツールの印に数えない。
    if document.meta.doc_id.is_none() {
        let mut bytes = [0; 16];
        ids.fill_random(&mut bytes)?;
        document.meta.doc_id = Some(DocumentId::from_random_bytes(bytes));
    }
    signs.detected = signs.is_detected();
    Ok(OpenedDocument { document, signs })
}

/// 正規形の照合。改行を LF にそろえてから、Tepst の書き出しと比べる（05 §4.4）。
fn match_canonical(
    original: &str,
    file_version: u32,
    document: &Document,
    format: DocumentFormat,
) -> CanonicalMatch {
    // 古い版は、書き出すと必ず形が変わるので照合しない
    if file_version < CURRENT_SCHEMA_VERSION {
        return CanonicalMatch::Skipped;
    }
    // Windows の Git が CRLF に変えることがあるため。JSON の文字列の中には生の CR を書けないので、
    // 置き換えても文字列の値は変わらない
    let original = original.replace("\r\n", "\n").replace('\r', "\n");
    let is_written_as = |format| {
        // 厳格な読み込みを通った文書なので、書き出せないことはまず無い。書き出せないなら Tepst の正規形ではない
        write_canonical(document, format).is_ok_and(|written| written == original)
    };
    let matched = match format {
        DocumentFormat::Package => is_written_as(DocumentFormat::Package),
        // フォルダ形式では `meta.updatedAt` を比べない（05 §4.1）。ZIP を手で展開したフォルダは
        // `updatedAt` を持つので、持つ形の書き出しとも比べる
        DocumentFormat::Folder => {
            is_written_as(DocumentFormat::Folder)
                || (document.meta.updated_at.is_some() && is_written_as(DocumentFormat::Package))
        }
    };
    if matched {
        CanonicalMatch::Matched
    } else {
        CanonicalMatch::Mismatched
    }
}

/// `id` を持つ値（ブロック・リストの項目・表の行とセル・数式）のフィールドを受け取る関数。
type VisitIdHolder<'a> = dyn FnMut(&mut Map<String, Value>) -> Result<(), TepstError> + 'a;

/// `id` を持つブロックの種類。
#[derive(Clone, Copy)]
enum Container {
    /// `children` にインラインを並べる（段落・表題・見出し）。
    Inlines,
    /// `caption` にインラインを並べる（図）。
    Figure,
    /// 中にブロックもインラインも持たない既知のブロック。
    Leaf,
    /// `children` にブロックを並べる（引用・`pluginBlock`）。
    Blocks,
    /// `items` にリストの項目を並べる。
    List,
    /// `rows` に表の行を並べる。
    Table,
}

fn container_of(node_type: &str) -> Option<Container> {
    if !is_known_block_type(node_type) {
        return None;
    }
    Some(match node_type {
        "paragraph" | "title" | "heading" => Container::Inlines,
        "figure" => Container::Figure,
        "blockquote" | "pluginBlock" => Container::Blocks,
        "bulletList" | "orderedList" => Container::List,
        "table" => Container::Table,
        _ => Container::Leaf,
    })
}

/// ブロックの並びの中の、`id` を持つ値（ブロック・リストの項目・表の行とセル・数式）を文書の順にたどる。
///
/// 親を子より先に渡す。既知のブロック以外（未知のノード・`type` が文字列でない値・オブジェクトでない値）は
/// 中もたどらない。形の誤りは、この後の厳格な読み込みがエラーにする。
/// 再帰の深さは、解析できた JSON の深さ（`serde_json` の上限で 128 段）で抑えられている。
fn for_each_id_holder(blocks: &mut Value, visit: &mut VisitIdHolder<'_>) -> Result<(), TepstError> {
    let Some(blocks) = blocks.as_array_mut() else {
        return Ok(());
    };
    for block in blocks {
        let Some(fields) = block.as_object_mut() else {
            continue;
        };
        let Some(container) = fields
            .get("type")
            .and_then(Value::as_str)
            .and_then(container_of)
        else {
            continue;
        };
        visit(fields)?;
        match container {
            Container::Inlines => {
                if let Some(children) = fields.get_mut("children") {
                    for_each_inline_id_holder(children, visit)?;
                }
            }
            Container::Figure => {
                if let Some(caption) = fields.get_mut("caption") {
                    for_each_inline_id_holder(caption, visit)?;
                }
            }
            Container::Leaf => {}
            Container::Blocks => {
                if let Some(children) = fields.get_mut("children") {
                    for_each_id_holder(children, visit)?;
                }
            }
            Container::List => {
                for item in objects(fields.get_mut("items")) {
                    visit(item)?;
                    if let Some(children) = item.get_mut("children") {
                        for_each_id_holder(children, visit)?;
                    }
                }
            }
            Container::Table => {
                for row in objects(fields.get_mut("rows")) {
                    visit(row)?;
                    for cell in objects(row.get_mut("cells")) {
                        visit(cell)?;
                        if let Some(children) = cell.get_mut("children") {
                            for_each_id_holder(children, visit)?;
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

/// インラインの並びの中の、`id` を持つ数式（`math`）を文書の順にたどる（05 §4.3）。
///
/// 未知のインラインは中も含めてたどらない。
fn for_each_inline_id_holder(
    inlines: &mut Value,
    visit: &mut VisitIdHolder<'_>,
) -> Result<(), TepstError> {
    let Some(inlines) = inlines.as_array_mut() else {
        return Ok(());
    };
    for inline in inlines {
        let Some(fields) = inline.as_object_mut() else {
            continue;
        };
        let Some(ty) = fields.get("type").and_then(Value::as_str) else {
            continue;
        };
        match ty {
            "math" => visit(fields)?,
            "footnote" => {
                if let Some(content) = fields.get_mut("content") {
                    for_each_inline_id_holder(content, visit)?;
                }
            }
            "link" | "pluginInline" => {
                if let Some(children) = fields.get_mut("children") {
                    for_each_inline_id_holder(children, visit)?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

/// 配列の中のオブジェクト。配列でなければ空。
fn objects(value: Option<&mut Value>) -> impl Iterator<Item = &mut Map<String, Value>> {
    value
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object_mut)
}

/// `id` の検査の分類（05 §4.3 の表）。
enum IdState<'a> {
    Marked(&'a str),
    Unmarked,
    Invalid,
}

fn classify(fields: &Map<String, Value>) -> IdState<'_> {
    match fields.get("id").and_then(Value::as_str) {
        Some(id) if block_id::is_marked(id) => IdState::Marked(id),
        Some(id) if block_id::parse_uuid(id).is_some() => IdState::Unmarked,
        _ => IdState::Invalid,
    }
}

/// `id` を検査し、05 §4.3 の表のとおりに振り直す。
fn repair_ids(
    body: &mut Value,
    ids: &mut dyn IdSource,
    signs: &mut ExternalToolSigns,
) -> Result<(), TepstError> {
    // 新しい `id` が、後ろにある印のある `id` と重ならないように、先に全部を集める
    let mut existing = BTreeSet::new();
    for_each_id_holder(body, &mut |fields| {
        if let IdState::Marked(id) = classify(fields) {
            existing.insert(id.to_owned());
        }
        Ok(())
    })?;

    let mut used = BTreeSet::new();
    for_each_id_holder(body, &mut |fields| {
        let count = match classify(fields) {
            IdState::Marked(id) if used.insert(id.to_owned()) => return Ok(()),
            IdState::Marked(_) => &mut signs.duplicate_ids,
            IdState::Unmarked => &mut signs.unmarked_ids,
            IdState::Invalid => &mut signs.invalid_ids,
        };
        *count = count.saturating_add(1);
        let id = new_id(ids, |id| existing.contains(id) || used.contains(id))?;
        used.insert(id.clone());
        fields.insert("id".to_owned(), Value::String(id));
        Ok(())
    })
}

/// `is_taken` に当たらない新しい `id` を作る。
fn new_id(ids: &mut dyn IdSource, is_taken: impl Fn(&str) -> bool) -> Result<String, TepstError> {
    for _ in 0..MAX_ID_ATTEMPTS {
        let id = block_id::generate_block_id(ids)?;
        if !is_taken(&id) {
            return Ok(id);
        }
    }
    Err(TepstError::Internal {
        message: format!("既存の id と重ならない id を {MAX_ID_ATTEMPTS} 回で作れませんでした"),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::block_id::testing::CountingSource;
    use crate::block_id::{block_id_from_parts, is_marked};
    use crate::load;
    use crate::node::{BlockNode, InlineNode};

    const PARAGRAPH: &str = include_str!("../tests/fixtures/v1/paragraph.json");

    /// `n` 番目の印のある `id`。
    fn marked(n: u8) -> String {
        block_id_from_parts(1_730_253_600_000, [0, 0, 0, 0, 0, n])
    }

    fn doc_value(body: Value) -> Value {
        let mut value: Value = serde_json::from_str(PARAGRAPH).unwrap();
        value["meta"]["docId"] = json!("0123456789abcdef0123456789abcdef");
        value["body"] = body;
        value
    }

    fn doc_text(body: Value) -> String {
        doc_value(body).to_string()
    }

    fn paragraph(id: impl Into<Value>) -> Value {
        json!({ "type": "paragraph", "id": id.into(), "children": [{ "type": "text", "text": "a" }] })
    }

    fn open(text: &str) -> OpenedDocument {
        open_document(text, DocumentFormat::Package, &mut CountingSource::new()).unwrap()
    }

    #[test]
    fn assigns_missing_document_id_and_preserves_it_after_save() {
        let mut legacy = load(&doc_text(json!([paragraph(marked(1))]))).unwrap();
        legacy.meta.doc_id = None;
        for format in [DocumentFormat::Package, DocumentFormat::Folder] {
            let text = write_canonical(&legacy, format).unwrap();
            let mut source = CountingSource::new();
            let opened = open_document(&text, format, &mut source).unwrap();
            let other = open_document(&text, format, &mut source).unwrap();
            let id = opened.document.meta.doc_id.as_ref().unwrap();
            assert_eq!(id.as_str().len(), 32);
            assert_ne!(opened.document.meta.doc_id, other.document.meta.doc_id);
            assert!(!opened.signs.detected);
            let saved = write_canonical(&opened.document, format).unwrap();
            let reopened = open_document(&saved, format, &mut source).unwrap();
            assert_eq!(reopened.document.meta.doc_id.as_ref(), Some(id));
            assert_eq!(source.calls, 2);
            assert!(!reopened.signs.detected);
        }
    }

    #[test]
    fn rejects_an_empty_document_id_on_open() {
        let mut legacy = doc_value(json!([paragraph(marked(1))]));
        legacy["meta"]["docId"] = json!("");
        let mut source = CountingSource::new();
        let result = open_document(&legacy.to_string(), DocumentFormat::Package, &mut source);
        assert!(matches!(result, Err(TepstError::InvalidDocument { .. })));
        assert_eq!(source.calls, 0);
    }

    /// 正規形で書いた文書の文字列。
    fn canonical(body: Value, format: DocumentFormat) -> String {
        write_canonical(&load(&doc_text(body)).unwrap(), format).unwrap()
    }

    /// 文書の中の `id` を持つ値の `id` を、文書の順に集める。
    fn all_ids(document: &Document) -> Vec<String> {
        let mut value = serde_json::to_value(document).unwrap();
        let mut out = Vec::new();
        for_each_id_holder(&mut value["body"], &mut |fields| {
            out.push(fields["id"].as_str().unwrap().to_owned());
            Ok(())
        })
        .unwrap();
        out
    }

    fn no_signs(canonical: CanonicalMatch) -> ExternalToolSigns {
        ExternalToolSigns {
            has_bom: false,
            unmarked_ids: 0,
            invalid_ids: 0,
            duplicate_ids: 0,
            canonical,
            detected: matches!(canonical, CanonicalMatch::Mismatched),
        }
    }

    fn generate(source: &mut CountingSource) -> String {
        block_id::generate_block_id(source).unwrap()
    }

    // 05 §4.3 の表: 印のある UUID はそのまま使う
    #[test]
    fn keeps_marked_ids_of_a_canonical_file() {
        let text = canonical(
            json!([paragraph(marked(1)), paragraph(marked(2))]),
            DocumentFormat::Package,
        );
        let opened = open(&text);
        assert_eq!(opened.signs, no_signs(CanonicalMatch::Matched));
        assert!(!opened.signs.is_detected());
        assert_eq!(opened.document, load(&text).unwrap());
        assert_eq!(all_ids(&opened.document), [marked(1), marked(2)]);
    }

    // 05 §4.3 の表: 印のない UUID（v4・印の無い v7）は振り直し、外部ツールの印にする
    #[test]
    fn reassigns_unmarked_uuids() {
        let v4 = "3f1c2b4a-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
        let unmarked_v7 = "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d";
        let opened = open(&doc_text(json!([
            paragraph(v4),
            paragraph(marked(1)),
            paragraph(unmarked_v7)
        ])));
        let ids = all_ids(&opened.document);
        assert_eq!(opened.signs.unmarked_ids, 2);
        assert_eq!(opened.signs.reassigned_ids(), 2);
        assert!(opened.signs.is_detected());
        assert!(opened.signs.detected);
        assert!(ids.iter().all(|id| is_marked(id)), "{ids:?}");
        assert_eq!(ids[1], marked(1));
        assert!(!ids.contains(&v4.to_owned()) && !ids.contains(&unmarked_v7.to_owned()));
    }

    // 05 §4.3: 重複として数えるのは印のある `id` だけ。印のない UUID は重複していても `unmarkedIds` で数える
    #[test]
    fn counts_duplicated_unmarked_uuids_as_unmarked() {
        let v4 = "3f1c2b4a-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
        let opened = open(&doc_text(json!([paragraph(v4), paragraph(v4)])));
        assert_eq!(opened.signs.unmarked_ids, 2);
        assert_eq!(opened.signs.duplicate_ids, 0);
    }

    // 05 §4.3 の表: `id` が無い、UUID の形式でない（大文字・数値・空・波括弧付きなど）は振り直す
    #[test]
    fn reassigns_missing_and_malformed_ids() {
        let missing = json!({ "type": "horizontalRule" });
        let upper = marked(1).to_uppercase();
        let braces = format!("{{{}}}", marked(2));
        let text = doc_text(json!([
            missing,
            paragraph(upper.as_str()),
            paragraph(braces.as_str()),
            paragraph(""),
            paragraph(42),
            paragraph(Value::Null),
            paragraph("p1"),
        ]));
        // `load` は `id` を検査しないが、無い・文字列でない `id` は型に合わずエラーになる（05 §4.3）
        assert!(matches!(
            load(&text),
            Err(TepstError::InvalidDocument { .. })
        ));
        let opened = open(&text);
        assert_eq!(opened.signs.invalid_ids, 7);
        assert_eq!(opened.signs.unmarked_ids + opened.signs.duplicate_ids, 0);
        let ids = all_ids(&opened.document);
        assert_eq!(ids.len(), 7);
        assert!(ids.iter().all(|id| is_marked(id)), "{ids:?}");
        assert!(!ids.contains(&marked(1)) && !ids.contains(&marked(2)));
    }

    // 05 §4.3 の表: 重複した `id` は先頭を残し、以降を振り直す。入れ子の中との重複も同じ
    #[test]
    fn keeps_the_first_of_duplicated_ids() {
        let opened = open(&doc_text(json!([
            paragraph(marked(1)),
            { "type": "blockquote", "id": marked(2), "children": [paragraph(marked(1))] },
            paragraph(marked(2)),
            paragraph(marked(1)),
        ])));
        assert_eq!(opened.signs.duplicate_ids, 3);
        assert_eq!(opened.signs.reassigned_ids(), 3);
        let ids = all_ids(&opened.document);
        assert_eq!(ids[0], marked(1));
        assert_eq!(ids[1], marked(2));
        let unique: BTreeSet<_> = ids.iter().collect();
        assert_eq!(unique.len(), ids.len(), "{ids:?}");
        assert!(ids.iter().all(|id| is_marked(id)));
    }

    /// 引用・リスト・表・`pluginBlock`・インラインの入れ子の中に数式も並べた本文。
    /// `id` は `id(n)` で作る（n は文書の順の番号）。
    fn nested(id: &dyn Fn(u8) -> Value) -> Value {
        let math = |n: u8, display: bool| {
            let mut value = json!({ "type": "math", "id": id(n), "syntax": "typst", "src": "x" });
            if display {
                value["display"] = json!(true);
            }
            value
        };
        // `json!` の入れ子が深すぎるとマクロの展開の上限を超えるので、内側から組み立てる
        let ordered = json!({
            "type": "orderedList", "id": id(7),
            "items": [{ "id": id(8), "children": [paragraph(id(9))] }]
        });
        let plugin = json!({
            "type": "pluginBlock", "id": id(6), "plugin": "p", "node": "n", "children": [ordered]
        });
        let table = json!({
            "type": "table", "id": id(3),
            "rows": [{ "id": id(4), "cells": [{ "id": id(5), "children": [plugin] }] }]
        });
        let bullet = json!({
            "type": "bulletList", "id": id(1), "items": [{ "id": id(2), "children": [table] }]
        });
        let heading = json!({
            "type": "heading", "id": id(10), "level": 1,
            "children": [math(11, false)]
        });
        let title = json!({ "type": "title", "id": id(23), "children": [math(24, false)] });
        let math_paragraph = json!({
            "type": "paragraph", "id": id(13),
            "children": [
                math(14, true),
                { "type": "footnote", "content": [math(15, false)] },
                { "type": "link", "url": "https://example.com", "children": [math(16, false)] },
                { "type": "pluginInline", "plugin": "p", "node": "n", "children": [math(17, false)] },
            ]
        });
        let figure = json!({
            "type": "figure", "id": id(18), "asset": "assets/a.png",
            "caption": [math(19, false)]
        });
        json!([
            { "type": "blockquote", "id": id(0), "children": [bullet] },
            heading,
            { "type": "codeBlock", "id": id(12), "src": "x" },
            math_paragraph,
            figure,
            { "type": "horizontalRule", "id": id(20) },
            { "type": "pageBreak", "id": id(21) },
            { "type": "rawTypst", "id": id(22), "src": "x" },
            title,
        ])
    }

    // 入れ子のブロック・リストの項目・表の行とセル・数式の `id` もたどる（05 §4.3）
    #[test]
    fn checks_ids_inside_every_container() {
        let opened = open(&doc_text(nested(&|_| json!("x"))));
        assert_eq!(opened.signs.invalid_ids, 25);
        let ids = all_ids(&opened.document);
        assert_eq!(ids.len(), 25);
        assert!(ids.iter().all(|id| is_marked(id)), "{ids:?}");
        assert_eq!(ids.iter().collect::<BTreeSet<_>>().len(), 25);

        // 印のある `id` は入れ子の中でもそのまま
        let opened = open(&doc_text(nested(&|n| json!(marked(n)))));
        assert_eq!(opened.signs.reassigned_ids(), 0);
        assert_eq!(
            all_ids(&opened.document),
            (0..25).map(marked).collect::<Vec<_>>()
        );
        // 書き出した正規形を開き直すと、印は 1 つも無い
        let written = write_canonical(&opened.document, DocumentFormat::Package).unwrap();
        assert_eq!(open(&written).signs, no_signs(CanonicalMatch::Matched));
    }

    // 数式単体の無印 UUIDv7 も `unmarked_ids` として検出・振り直しする（05 §4.3、ADR-0011）
    #[test]
    fn reassigns_unmarked_uuid_on_math() {
        let unmarked_v7 = "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d";
        let opened = open(&doc_text(json!([{
            "type": "paragraph",
            "id": marked(1),
            "children": [{ "type": "math", "id": unmarked_v7, "syntax": "typst", "src": "x" }],
        }])));
        assert_eq!(opened.signs.unmarked_ids, 1);
        assert_eq!(opened.signs.duplicate_ids, 0);
        assert_eq!(opened.signs.invalid_ids, 0);
        assert_eq!(opened.signs.reassigned_ids(), 1);
        let ids = all_ids(&opened.document);
        assert_eq!(ids.len(), 2);
        assert_eq!(ids[0], marked(1));
        assert!(is_marked(&ids[1]), "{ids:?}");
        assert_ne!(ids[1], unmarked_v7);
    }

    // ブロックと数式は `id` の名前空間を共有し、未知のインラインの中の数式は触らない（05 §4.3、ADR-0011）
    #[test]
    fn math_shares_id_namespace_with_blocks_and_ignores_unknown_inline() {
        let math = |id: Value| json!({ "type": "math", "id": id, "syntax": "typst", "src": "x" });
        let unknown_inline = json!({
            "type": "ext.sample.chip", "id": "ignored",
            "children": [math(json!(marked(1)))]
        });
        let opened = open(&doc_text(json!([
            paragraph(marked(1)),
            { "type": "paragraph", "id": marked(2), "children": [
                unknown_inline.clone(),
                math(json!(marked(1))),
                math(json!(marked(2))),
                math(json!("bad")),
            ] },
            paragraph(marked(2)),
        ])));
        assert_eq!(opened.signs.duplicate_ids, 3);
        assert_eq!(opened.signs.invalid_ids, 1);
        let ids = all_ids(&opened.document);
        assert_eq!(ids.len(), 6);
        assert_eq!(ids[0], marked(1));
        assert_eq!(ids[1], marked(2));
        assert!(ids.iter().all(|id| is_marked(id)), "{ids:?}");
        assert_eq!(ids.iter().collect::<BTreeSet<_>>().len(), 6);
        let BlockNode::Paragraph(p) = &opened.document.body[1] else {
            panic!("段落のはず");
        };
        assert_eq!(p.children[0], InlineNode::Unknown(unknown_inline));
    }

    // 未知のノードは中も含めて検査も修復もしない（05 §4.3）
    #[test]
    fn does_not_touch_unknown_nodes() {
        let unknown = json!({
            "type": "ext.sample.box", "id": "x",
            "children": [paragraph("y"), paragraph(marked(1))]
        });
        let opened = open(&doc_text(json!([unknown.clone(), paragraph(marked(1))])));
        assert_eq!(opened.signs.reassigned_ids(), 0);
        assert_eq!(opened.document.body[0], BlockNode::Unknown(unknown));
        assert_eq!(all_ids(&opened.document), [marked(1)]);
    }

    // 振り直す `id` は、ファイルの後ろにある印のある `id` と重ならない。重なれば作り直す
    #[test]
    fn new_ids_do_not_collide_with_later_marked_ids() {
        // CountingSource の 1 回目の値で作られる `id` を、後ろのブロックに置く
        let first = generate(&mut CountingSource::new());
        let text = doc_text(json!([paragraph("x"), paragraph(first.as_str())]));
        let mut source = CountingSource::new();
        let opened = open_document(&text, DocumentFormat::Package, &mut source).unwrap();
        let ids = all_ids(&opened.document);
        assert_eq!(ids[1], first);
        assert_ne!(ids[0], first);
        assert!(is_marked(&ids[0]));
        assert_eq!(source.calls, 2);
        assert_eq!(opened.signs.invalid_ids, 1);
    }

    // 生成器が同じ値しか返さないと、重ならない `id` を作れずに止まる（無限に回らない）
    #[test]
    fn stops_when_the_source_keeps_returning_taken_ids() {
        let mut source = CountingSource::new();
        source.repeat = Some(1);
        let text = doc_text(json!([paragraph("x"), paragraph("y")]));
        let err = open_document(&text, DocumentFormat::Package, &mut source).unwrap_err();
        assert!(matches!(err, TepstError::Internal { .. }), "{err:?}");
        assert_eq!(source.calls, 1 + u64::from(MAX_ID_ATTEMPTS));
    }

    // 05 §4.4: BOM は解析の前に取り除き、外部ツールの印にする。照合は BOM を除いて行う
    #[test]
    fn strips_bom_and_records_it() {
        let text = canonical(json!([paragraph(marked(1))]), DocumentFormat::Package);
        // `load` は BOM 付きのファイルを読めない
        assert!(load(&format!("\u{feff}{text}")).is_err());
        let opened = open(&format!("\u{feff}{text}"));
        assert!(opened.signs.has_bom);
        assert!(opened.signs.is_detected());
        assert_eq!(opened.signs.canonical, CanonicalMatch::Matched);
        assert_eq!(opened.document, load(&text).unwrap());
        // 取り除くのは先頭の 1 つだけ
        let twice = open_document(
            &format!("\u{feff}\u{feff}{text}"),
            DocumentFormat::Package,
            &mut CountingSource::new(),
        );
        assert!(twice.is_err());
    }

    // 05 §4.4: 比べる前に改行を LF にそろえる。CRLF は外部ツールの印にしない
    #[test]
    fn crlf_is_not_a_sign() {
        let text = canonical(json!([paragraph(marked(1))]), DocumentFormat::Package);
        for newline in ["\r\n", "\r"] {
            let opened = open(&text.replace('\n', newline));
            assert_eq!(
                opened.signs,
                no_signs(CanonicalMatch::Matched),
                "{newline:?}"
            );
        }
    }

    // 05 §4.4: 正規形と違うファイル（整形の違い・キーの順序・既定値のキー）は外部ツールの印にする
    #[test]
    fn records_files_not_in_the_canonical_form() {
        let body = json!([paragraph(marked(1))]);
        let text = canonical(body.clone(), DocumentFormat::Package);
        let compact = doc_text(body);
        let reordered = doc_value(json!([{
            "id": marked(1), "type": "paragraph", "children": [{ "type": "text", "text": "a" }]
        }]));
        let reordered = format!("{}\n", serde_json::to_string_pretty(&reordered).unwrap());
        let with_default = text.replace(r#""text": "a""#, r#""text": "a", "marks": []"#);
        for (name, other) in [
            ("1 行", compact),
            ("キーの順序", reordered),
            ("既定値のキー", with_default),
            ("末尾の改行なし", text.trim_end().to_owned()),
            ("末尾の改行 2 つ", format!("{text}\n")),
        ] {
            let opened = open(&other);
            assert_eq!(opened.signs, no_signs(CanonicalMatch::Mismatched), "{name}");
            assert!(opened.signs.is_detected(), "{name}");
            assert_eq!(opened.document, load(&text).unwrap(), "{name}");
        }
    }

    // `id` を振り直したときは、書き出しも元のファイルと必ず違う
    #[test]
    fn reassigned_ids_also_make_the_file_mismatch() {
        let text = canonical(
            json!([paragraph("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d")]),
            DocumentFormat::Package,
        );
        let opened = open(&text);
        assert_eq!(opened.signs.unmarked_ids, 1);
        assert_eq!(opened.signs.canonical, CanonicalMatch::Mismatched);
    }

    // 05 §4.4: フォルダ形式では `meta.updatedAt` を比べない（05 §4.1）
    #[test]
    fn folder_format_ignores_updated_at() {
        let body = json!([paragraph(marked(1))]);
        let package = canonical(body.clone(), DocumentFormat::Package);
        let folder = canonical(body, DocumentFormat::Folder);
        assert_ne!(package, folder);
        let open_as = |text: &str, format| {
            open_document(text, format, &mut CountingSource::new())
                .unwrap()
                .signs
                .canonical
        };
        // ZIP を手で展開したフォルダ（`updatedAt` を持つ）も印にしない
        assert_eq!(
            open_as(&folder, DocumentFormat::Folder),
            CanonicalMatch::Matched
        );
        assert_eq!(
            open_as(&package, DocumentFormat::Folder),
            CanonicalMatch::Matched
        );
        // パッケージ形式は `updatedAt` も比べる（無い文書は、書き出しても無い）
        assert_eq!(
            open_as(&package, DocumentFormat::Package),
            CanonicalMatch::Matched
        );
        assert_eq!(
            open_as(&folder, DocumentFormat::Package),
            CanonicalMatch::Matched
        );
        // `updatedAt` 以外の違いは、フォルダ形式でも印にする
        for text in [&folder, &package] {
            let changed = text.replace("\"title\": \"無題\"", "\"title\":\"無題\"");
            assert_eq!(
                open_as(&changed, DocumentFormat::Folder),
                CanonicalMatch::Mismatched
            );
        }
    }

    // 05 §4.4: `schemaVersion` が古いファイルは照合しない（書き出すと必ず形が変わるため）。
    // 版 1 より古い版は無いので、照合の関数を古い版の番号で直接呼んで確かめる
    #[test]
    fn older_schema_version_is_not_compared() {
        let text = doc_text(json!([paragraph(marked(1))]));
        let document = load(&text).unwrap();
        let current = document.schema_version;
        assert_eq!(
            match_canonical(&text, current - 1, &document, DocumentFormat::Package),
            CanonicalMatch::Skipped
        );
        assert_eq!(
            match_canonical(&text, current, &document, DocumentFormat::Package),
            CanonicalMatch::Mismatched
        );
        assert!(!no_signs(CanonicalMatch::Skipped).is_detected());
    }

    // 解析・版の確認・厳格な読み込みのエラーは `load` と同じ
    #[test]
    fn errors_are_the_same_as_load() {
        let broken_level = doc_text(json!([{
            "type": "heading", "id": marked(1), "level": 7, "children": []
        }]));
        let inline_as_block = doc_text(json!([{ "type": "text", "text": "a" }]));
        let mut newer = doc_value(json!([]));
        newer["schemaVersion"] = json!(crate::CURRENT_SCHEMA_VERSION + 1);
        for text in [
            "{".to_owned(),
            "[]".to_owned(),
            r#"{ "body": [] }"#.to_owned(),
            broken_level,
            inline_as_block,
            newer.to_string(),
        ] {
            let opened = open_document(&text, DocumentFormat::Package, &mut CountingSource::new());
            assert_eq!(opened.unwrap_err(), load(&text).unwrap_err(), "{text}");
        }
        // `id` を直しても型に合わない文書は読めない
        let mut extra = doc_value(json!([paragraph("x")]));
        extra["body"][0]["extra"] = json!(1);
        let err = open_document(
            &extra.to_string(),
            DocumentFormat::Package,
            &mut CountingSource::new(),
        )
        .unwrap_err();
        assert!(matches!(err, TepstError::InvalidDocument { .. }), "{err:?}");
    }

    // 振り直しはファイルに反映されないので、開いて閉じただけなら次に開いたときも同じ検知になる
    #[test]
    fn same_file_gives_the_same_signs_again() {
        let text = doc_text(json!([
            paragraph("x"),
            paragraph(marked(1)),
            paragraph(marked(1))
        ]));
        let first = open(&text);
        let second = open(&text);
        assert_eq!(first.signs, second.signs);
        assert_eq!(first.signs.invalid_ids, 1);
        assert_eq!(first.signs.duplicate_ids, 1);
    }

    #[test]
    fn serializes_signs_in_camel_case() {
        let signs = ExternalToolSigns {
            has_bom: true,
            unmarked_ids: 1,
            invalid_ids: 2,
            duplicate_ids: 3,
            canonical: CanonicalMatch::Skipped,
            detected: true,
        };
        assert_eq!(
            serde_json::to_value(signs).unwrap(),
            json!({
                "hasBom": true, "unmarkedIds": 1, "invalidIds": 2, "duplicateIds": 3,
                "canonical": "skipped", "detected": true
            })
        );
    }
}
