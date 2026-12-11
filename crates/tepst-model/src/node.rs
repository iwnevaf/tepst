// 初版: Claude Code / claude-opus-5-5 / 2026-11-02 (#101)

//! ブロックとインラインのノード（`docs/05_document_model.md` §2.1）。
//!
//! 既知の `type` は厳格に読み、置く場所が違えばエラーにする。それ以外は `Unknown` に元の JSON のまま保持する。

use std::ops::RangeInclusive;

use serde::de::{DeserializeOwned, Error as _};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

/// 見出しの `level` の範囲。
const HEADING_LEVELS: RangeInclusive<u8> = 1..=6;

/// 既知のブロックの読み方。
type BlockReader = fn(Value) -> Result<BlockNode, serde_json::Error>;

/// 既知のインラインの読み方。
type InlineReader = fn(Value) -> Result<InlineNode, serde_json::Error>;

/// ノードの `type` を読む。`type` が文字列でないものは、未知のノードではなく壊れた文書として扱う。
fn node_type<E: serde::de::Error>(value: &Value) -> Result<&str, E> {
    value
        .get("type")
        .and_then(Value::as_str)
        .ok_or_else(|| E::custom("ノードの type が文字列ではありません"))
}

/// 既知のノードを厳格に読む。失敗は `Unknown` に落とさず、エラーにする（05 §2.1）。
fn read_known<T: DeserializeOwned, E: serde::de::Error>(mut value: Value) -> Result<T, E> {
    // `deny_unknown_fields` の型に `type` を渡さない
    if let Some(fields) = value.as_object_mut() {
        fields.remove("type");
    }
    serde_json::from_value(value).map_err(E::custom)
}

/// ブロック（縦に並ぶ要素）。`Unknown` 以外のどのブロックも `id` を持つ。
///
/// Deserialize は手書きにする。`#[serde(untagged)]` と組み合わせて derive すると、
/// 既知の `type` でフィールドが壊れているノードまで `Unknown` として読み込まれるためである（05 §2.1）。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
// Deserialize は手書きで、既知のノードは deny_unknown_fields の型で読む。Schema もそれに合わせる。
// 説明は外部向けに書き直す（上の doc コメントは Rust の実装の説明なので、公開する Schema に出さない）
#[cfg_attr(
    feature = "json-schema",
    schemars(
        deny_unknown_fields,
        description = "ブロック（縦に並ぶ要素）。未知のノード以外は `id` を持つ。"
    )
)]
pub enum BlockNode {
    /// 表題。
    Title(TitleBlock),
    /// 見出し。
    Heading(HeadingBlock),
    /// 段落。
    Paragraph(ParagraphBlock),
    /// 箇条書き。
    BulletList(ListBlock),
    /// 番号付きリスト。
    OrderedList(ListBlock),
    /// 引用。
    Blockquote(BlockquoteBlock),
    /// コードブロック。
    CodeBlock(CodeBlockNode),
    /// 図（画像とキャプション）。
    Figure(FigureBlock),
    /// 表。
    Table(TableBlock),
    /// 水平線。
    HorizontalRule {
        /// ブロックの ID（05 §2）。
        id: String,
    },
    /// 改ページ。
    PageBreak {
        /// ブロックの ID（05 §2）。
        id: String,
    },
    /// Typst のソースを直接書くブロック（F-16）。
    RawTypst(RawTypstBlock),
    /// プラグインのブロック。
    PluginBlock(PluginBlockNode),
    /// 未知のノード（将来のバージョンなど）。元の JSON をそのまま持つ。
    #[serde(untagged)]
    #[cfg_attr(
        feature = "json-schema",
        schemars(
            description = "未知のノード（将来の版のノードなど）。既知のブロック・インラインのどれでもない `type` を持つ。中身は検査せず、元の JSON のまま保持する。"
        )
    )]
    Unknown(
        #[cfg_attr(
            feature = "ts-export",
            ts(type = "{ type: string; [key: string]: unknown }")
        )]
        #[cfg_attr(feature = "json-schema", schemars(schema_with = "unknown_node_schema"))]
        Value,
    ),
}

/// [`BlockNode::HorizontalRule`]・[`BlockNode::PageBreak`] のフィールド。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IdFields {
    id: String,
}

/// `type` に対応するブロックの読み方。既知のブロックの `type` はここだけに書く。
///
/// 既知かどうかの判定も兼ねるので、ノードを足すときはここに足せば、
/// インラインの位置に置かれたときのエラー（[`InlineNode`] の Deserialize）にも漏れなく入る。
fn block_reader(node_type: &str) -> Option<BlockReader> {
    let read: BlockReader = match node_type {
        "title" => |value| read_known(value).map(BlockNode::Title),
        "heading" => |value| {
            let block: HeadingBlock = read_known(value)?;
            if !HEADING_LEVELS.contains(&block.level) {
                return Err(serde_json::Error::custom(
                    "見出しの level は 1 から 6 の整数でなければなりません",
                ));
            }
            Ok(BlockNode::Heading(block))
        },
        "paragraph" => |value| read_known(value).map(BlockNode::Paragraph),
        "bulletList" => |value| read_known(value).map(BlockNode::BulletList),
        "orderedList" => |value| read_known(value).map(BlockNode::OrderedList),
        "blockquote" => |value| read_known(value).map(BlockNode::Blockquote),
        "codeBlock" => |value| read_known(value).map(BlockNode::CodeBlock),
        "figure" => |value| read_known(value).map(BlockNode::Figure),
        "table" => |value| {
            let table: TableBlock = read_known(value)?;
            check_table_shape(&table).map_err(serde_json::Error::custom)?;
            Ok(BlockNode::Table(table))
        },
        "horizontalRule" => |value| {
            let IdFields { id } = read_known(value)?;
            Ok(BlockNode::HorizontalRule { id })
        },
        "pageBreak" => |value| {
            let IdFields { id } = read_known(value)?;
            Ok(BlockNode::PageBreak { id })
        },
        "rawTypst" => |value| read_known(value).map(BlockNode::RawTypst),
        "pluginBlock" => |value| read_known(value).map(BlockNode::PluginBlock),
        _ => return None,
    };
    Some(read)
}

impl<'de> Deserialize<'de> for BlockNode {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        let ty = node_type(&value)?;
        if let Some(read) = block_reader(ty) {
            return read(value).map_err(D::Error::custom);
        }
        if inline_reader(ty).is_some() {
            return Err(D::Error::custom(format!(
                "インラインのノード {ty} はブロックの位置に置けません"
            )));
        }
        if DEPRECATED_NODE_TYPES.contains(&ty) {
            return Err(D::Error::custom(format!(
                "廃止されたノード {ty} は読み込めません（math を使ってください）"
            )));
        }
        Ok(Self::Unknown(value))
    }
}

/// 表題。文書の題名を本文に出すブロックで、見出しと違って階層も番号も持たない。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct TitleBlock {
    /// ブロックの ID（05 §2）。
    pub id: String,
    /// 表題の中身。
    #[serde(deserialize_with = "deserialize_non_display_inlines")]
    #[cfg_attr(
        feature = "json-schema",
        schemars(schema_with = "non_display_inlines_schema")
    )]
    pub children: Vec<InlineNode>,
}

/// 見出し。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct HeadingBlock {
    /// ブロックの ID（05 §2）。
    pub id: String,
    /// 見出しの階層。1 から 6 で、1 が最上位である。
    #[cfg_attr(feature = "json-schema", schemars(range(min = 1, max = 6)))]
    pub level: u8,
    /// 見出しの中身。
    #[serde(deserialize_with = "deserialize_non_display_inlines")]
    #[cfg_attr(
        feature = "json-schema",
        schemars(schema_with = "non_display_inlines_schema")
    )]
    pub children: Vec<InlineNode>,
}

/// 段落。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct ParagraphBlock {
    /// ブロックの ID（UUIDv7）。作成時に付け、文書が続く限り変えない（05 §2）。
    pub id: String,
    /// 段落の揃え。無ければ文書の設定に従う。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub align: Option<ParagraphAlign>,
    /// 段落の中身。
    pub children: Vec<InlineNode>,
}

/// 段落の揃え。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub enum ParagraphAlign {
    /// 左揃え。
    Left,
    /// 中央揃え。
    Center,
    /// 右揃え。
    Right,
    /// 両端揃え。
    Justify,
}

/// 箇条書き・番号付きリスト。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct ListBlock {
    /// ブロックの ID（05 §2）。
    pub id: String,
    /// リストの項目。
    pub items: Vec<ListItem>,
}

/// リストの項目。入れ子のリストは `children` の中のリストのブロックで表す。
///
/// 項目はリストの中にしか置けないので、[`BlockNode`] には入れない。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
#[cfg_attr(
    feature = "json-schema",
    schemars(
        description = "リストの項目。入れ子のリストは `children` の中のリストのブロックで表す。`type` を持たず、リストの中にしか置けない。"
    )
)]
pub struct ListItem {
    /// 項目の ID。ブロックの `id` と同じ規則で扱う（05 §2・§4.3）。
    pub id: String,
    /// 項目の中身。
    pub children: Vec<BlockNode>,
}

/// 引用。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct BlockquoteBlock {
    /// ブロックの ID（05 §2）。
    pub id: String,
    /// 引用の中身。
    pub children: Vec<BlockNode>,
}

/// コードブロック。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct CodeBlockNode {
    /// ブロックの ID（05 §2）。
    pub id: String,
    /// 構文強調に使う言語の名前（Typst の `raw` の `lang`）。無ければ強調しない。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub language: Option<String>,
    /// コード。書かれた文字列のまま持つ。
    pub src: String,
}

/// 数式の記法（ADR-0004）。値の意味は `schemaVersion` ごとに定める（05 §3）。
///
/// 未知の値は読み込みエラーにする。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
#[cfg_attr(
    feature = "json-schema",
    schemars(description = "数式の記法（ADR-0004）。")
)]
pub enum MathSyntax {
    /// 手書きの Typst。
    #[serde(rename = "typst")]
    Typst,
    /// 手書きの LaTeX。
    #[serde(rename = "latex")]
    Latex,
    /// GUI で作った LaTeX。組版では [`MathSyntax::Latex`] と同じ変換器を通す。
    #[serde(rename = "latex-gui")]
    #[cfg_attr(
        feature = "json-schema",
        schemars(description = "GUI で作った LaTeX。組版では `latex` と同じ変換器を通す。")
    )]
    LatexGui,
}

/// 図（画像とキャプション）。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct FigureBlock {
    /// ブロックの ID（05 §2）。
    pub id: String,
    /// 画像のパス（`assets/` の下のファイルパス。05 §4.1）。ここでは中身を検査しない。
    pub asset: String,
    /// 画像の幅（`"60%"` など）。無ければ画像の元の大きさで置く。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub width: Option<String>,
    /// 図の配置。既定値の中央は出力しない（05 §4.2）。
    #[serde(default, skip_serializing_if = "FigureAlign::is_default")]
    #[cfg_attr(feature = "ts-export", ts(as = "Option<FigureAlign>", optional))]
    pub align: FigureAlign,
    /// キャプション。空ならキャプションを付けない。
    #[serde(deserialize_with = "deserialize_non_display_inlines")]
    #[cfg_attr(
        feature = "json-schema",
        schemars(schema_with = "non_display_inlines_schema")
    )]
    pub caption: Vec<InlineNode>,
}

/// 図の配置。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub enum FigureAlign {
    /// 左寄せ。
    Left,
    /// 中央。既定値。
    #[default]
    Center,
    /// 右寄せ。
    Right,
}

impl FigureAlign {
    /// 既定値（中央）かどうか。既定値のキーを書き出さないために使う（05 §4.2）。
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

/// 表。セルは行ごとに並べ、結合で隠れる位置のセルは持たない（Typst の `table.cell` と同じ形。05 §2）。
///
/// 形（行ごとの列の数・結合のはみ出し・見出しの範囲）は読み込みで検査し、不正ならエラーにする。
///
/// 形の不変条件（`colSpan`・`rowSpan` が 1 以上、行ごとの列の数がそろう、結合が表や見出し行の外に
/// はみ出さない、など。05 §2）は `load` の読み込みでしか検査しない。フィールドは公開しているので、
/// Rust のコードで組み立てる場合は呼び出し側がこれを守ること。守らない表は
/// [`write_canonical`](crate::write_canonical) が書き出しを止める（`serde` で直接書き出すと、
/// 次の読み込みでエラーになる）。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct TableBlock {
    /// ブロックの ID（05 §2）。
    pub id: String,
    /// 先頭から何行を見出し行にするか（Typst の `table.header`）。既定値 0 は出力しない。
    #[serde(default, skip_serializing_if = "is_zero")]
    #[cfg_attr(feature = "ts-export", ts(as = "Option<u32>", optional))]
    #[cfg_attr(feature = "json-schema", schemars(range(max = u32::MAX)))]
    pub header_rows: u32,
    /// 先頭から何列を見出し列にするか。既定値 0 は出力しない。
    #[serde(default, skip_serializing_if = "is_zero")]
    #[cfg_attr(feature = "ts-export", ts(as = "Option<u32>", optional))]
    #[cfg_attr(feature = "json-schema", schemars(range(max = u32::MAX)))]
    pub header_columns: u32,
    /// 表の行。1 行以上を持つ。
    #[cfg_attr(feature = "json-schema", schemars(length(min = 1)))]
    pub rows: Vec<TableRow>,
}

/// 表の行。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct TableRow {
    /// 行の ID。ブロックの `id` と同じ規則で扱う（05 §2・§4.3）。
    pub id: String,
    /// この行から始まるセル。上の行から縦に結合されたセルの位置は飛ばす。
    pub cells: Vec<TableCell>,
}

/// 表のセル。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct TableCell {
    /// セルの ID。ブロックの `id` と同じ規則で扱う（05 §2・§4.3）。
    pub id: String,
    /// 横に結合する列の数。1 以上で、既定値 1 は出力しない（Typst の `colspan`）。
    #[serde(default = "one", skip_serializing_if = "is_one")]
    #[cfg_attr(feature = "ts-export", ts(as = "Option<u32>", optional))]
    #[cfg_attr(feature = "json-schema", schemars(range(min = 1, max = u32::MAX)))]
    pub col_span: u32,
    /// 縦に結合する行の数。1 以上で、既定値 1 は出力しない（Typst の `rowspan`）。
    #[serde(default = "one", skip_serializing_if = "is_one")]
    #[cfg_attr(feature = "ts-export", ts(as = "Option<u32>", optional))]
    #[cfg_attr(feature = "json-schema", schemars(range(min = 1, max = u32::MAX)))]
    pub row_span: u32,
    /// セルの中身。
    pub children: Vec<BlockNode>,
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde の skip_serializing_if は参照を受け取る"
)]
fn is_zero(n: &u32) -> bool {
    *n == 0
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde の skip_serializing_if は参照を受け取る"
)]
fn is_one(n: &u32) -> bool {
    *n == 1
}

fn one() -> u32 {
    1
}

/// 縦の結合で、下の行のセルの位置をふさいでいる範囲。
struct RowSpanRange {
    /// ふさいでいる列の範囲（`start..end`）。
    start: u64,
    end: u64,
    /// ふさいでいる最後の行（この行を含む）。
    last_row: u64,
}

/// 表の形を検査する（05 §2）。
///
/// 1 行目のセルの幅の合計を列の数とし、各行のセルを左から空いている位置に置いていく。
/// 列の数に比例するメモリを使わないので、大きな `colSpan` でも確保の量は増えない。
fn check_table_shape(table: &TableBlock) -> Result<(), String> {
    if table.rows.is_empty() {
        return Err("表は 1 行以上の行を持たなければなりません".into());
    }
    let row_count = table.rows.len() as u64;
    let header_rows = u64::from(table.header_rows);
    if header_rows > row_count {
        return Err("表の headerRows が行の数を超えています".into());
    }
    let mut columns: Option<u64> = None;
    let mut spans: Vec<RowSpanRange> = Vec::new();
    for (row_index, row) in (0u64..).zip(&table.rows) {
        spans.retain(|span| span.last_row >= row_index);
        spans.sort_by_key(|span| span.start);
        let mut next_span = 0;
        let mut column = 0u64;
        let mut new_spans = Vec::new();
        for cell in &row.cells {
            if cell.col_span == 0 || cell.row_span == 0 {
                return Err("表のセルの colSpan と rowSpan は 1 以上でなければなりません".into());
            }
            // 上の行から結合されたセルの位置を飛ばす
            while let Some(span) = spans.get(next_span).filter(|span| span.start == column) {
                column = span.end;
                next_span += 1;
            }
            let end = column + u64::from(cell.col_span);
            if columns.is_some_and(|columns| end > columns) {
                return Err(format!(
                    "表の {} 行目のセルが列の数を超えています",
                    row_index + 1
                ));
            }
            if spans.get(next_span).is_some_and(|span| span.start < end) {
                return Err(format!(
                    "表の {} 行目のセルが、上の行から結合されたセルと重なっています",
                    row_index + 1
                ));
            }
            let last_row = row_index + u64::from(cell.row_span) - 1;
            if last_row >= row_count {
                return Err(format!(
                    "表の {} 行目のセルの rowSpan が表の外にはみ出しています",
                    row_index + 1
                ));
            }
            if row_index < header_rows && last_row >= header_rows {
                return Err(format!(
                    "表の {} 行目の見出しのセルの rowSpan が見出し行の外にはみ出しています",
                    row_index + 1
                ));
            }
            if last_row > row_index {
                new_spans.push(RowSpanRange {
                    start: column,
                    end,
                    last_row,
                });
            }
            column = end;
        }
        while let Some(span) = spans.get(next_span).filter(|span| span.start == column) {
            column = span.end;
            next_span += 1;
        }
        match columns {
            None if column == 0 => return Err("表の 1 行目にセルがありません".into()),
            None => columns = Some(column),
            Some(columns) if column != columns => {
                return Err(format!(
                    "表の {} 行目の列の数が 1 行目と合いません",
                    row_index + 1
                ));
            }
            Some(_) => {}
        }
        spans.extend(new_spans);
    }
    if columns.is_some_and(|columns| u64::from(table.header_columns) > columns) {
        return Err("表の headerColumns が列の数を超えています".into());
    }
    Ok(())
}

/// Typst のソースを直接書くブロック（F-16）。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct RawTypstBlock {
    /// ブロックの ID（05 §2）。
    pub id: String,
    /// Typst のソース。書かれた文字列のまま持つ。
    pub src: String,
}

/// プラグインのブロック。`#ext.<plugin>.<node>(attrs..)[children]` として出力する（06 §3.2）。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct PluginBlockNode {
    /// ブロックの ID（05 §2）。
    pub id: String,
    /// プラグイン ID（10 §4）。
    pub plugin: String,
    /// プラグインの中でのノードの名前。
    pub node: String,
    /// ノードの属性。中身はプラグインが決めるので、元の JSON のまま持つ。
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    #[cfg_attr(feature = "ts-export", ts(type = "Record<string, unknown>"))]
    pub attrs: Map<String, Value>,
    /// ノードの中身。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<BlockNode>,
}

/// インライン（段落の中に並ぶ要素）。Deserialize を手書きにする理由は [`BlockNode`] と同じ。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
// 属性の理由は BlockNode と同じ
#[cfg_attr(
    feature = "json-schema",
    schemars(
        deny_unknown_fields,
        description = "インライン（段落の中に並ぶ要素）。"
    )
)]
pub enum InlineNode {
    /// テキスト。
    Text {
        /// 文字列。
        text: String,
        /// テキストに付くマーク。
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        marks: Vec<TextMark>,
    },
    /// 数式（05 §2、ADR-0011）。`display: true` の別行数式は、段落の `children` の直下だけに置ける。
    Math {
        /// 数式の ID（05 §2・§4.3）。ブロックの `id` と名前空間を共有する。
        id: String,
        /// 別行数式なら `true`。インライン数式（`false`）は出力しない（05 §4.2）。
        #[serde(default, skip_serializing_if = "is_false")]
        #[cfg_attr(feature = "ts-export", ts(as = "Option<bool>", optional))]
        display: bool,
        /// 数式の記法。
        syntax: MathSyntax,
        /// 数式のソース。書かれた文字列のまま持ち、構文解析の結果は保存しない（ADR-0004）。
        src: String,
    },
    /// 強制改行。
    HardBreak,
    /// 脚注。
    Footnote {
        /// 脚注の本文。
        #[cfg_attr(
            feature = "json-schema",
            schemars(schema_with = "non_display_inlines_schema")
        )]
        content: Vec<InlineNode>,
    },
    /// リンク。
    Link {
        /// リンク先。
        url: String,
        /// リンクの表示内容。
        #[cfg_attr(
            feature = "json-schema",
            schemars(schema_with = "non_display_inlines_schema")
        )]
        children: Vec<InlineNode>,
    },
    /// プラグインのインライン。
    PluginInline(PluginInlineNode),
    /// 未知のノード（将来のバージョンなど）。元の JSON をそのまま持つ。
    #[serde(untagged)]
    #[cfg_attr(
        feature = "json-schema",
        schemars(
            description = "未知のノード（将来の版のノードなど）。既知のブロック・インラインのどれでもない `type` を持つ。中身は検査せず、元の JSON のまま保持する。"
        )
    )]
    Unknown(
        #[cfg_attr(
            feature = "ts-export",
            ts(type = "{ type: string; [key: string]: unknown }")
        )]
        #[cfg_attr(feature = "json-schema", schemars(schema_with = "unknown_node_schema"))]
        Value,
    ),
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde の skip_serializing_if は参照を受け取る"
)]
fn is_false(value: &bool) -> bool {
    !*value
}

/// 段落直下以外のインラインの並びを読む（05 §2、ADR-0011）。`display: true` の数式があればエラーにする。
fn deserialize_non_display_inlines<'de, D>(deserializer: D) -> Result<Vec<InlineNode>, D::Error>
where
    D: Deserializer<'de>,
{
    let inlines = Vec::<InlineNode>::deserialize(deserializer)?;
    if inlines
        .iter()
        .any(|inline| matches!(inline, InlineNode::Math { display: true, .. }))
    {
        return Err(D::Error::custom(
            "別行数式（display: true）は段落の children の直下にしか置けません",
        ));
    }
    Ok(inlines)
}

/// 段落直下以外のインラインの並びの JSON Schema。`display: true` の `math` を拒否する（05 §2、ADR-0011）。
#[cfg(feature = "json-schema")]
fn non_display_inlines_schema(generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
    let inline_schema = generator.subschema_for::<InlineNode>();
    schemars::json_schema!({
        "type": "array",
        "items": {
            "allOf": [
                inline_schema,
                {
                    "not": {
                        "type": "object",
                        "properties": {
                            "type": { "const": "math" },
                            "display": { "const": true }
                        },
                        "required": ["type", "display"]
                    }
                }
            ]
        }
    })
}

/// [`InlineNode::Text`] のフィールド。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TextFields {
    text: String,
    #[serde(default)]
    marks: Vec<TextMark>,
}

/// [`InlineNode::Math`] のフィールド。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MathFields {
    id: String,
    #[serde(default)]
    display: bool,
    syntax: MathSyntax,
    src: String,
}

/// [`InlineNode::HardBreak`] のフィールド。知らないフィールドを拒否するために置く。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HardBreakFields {}

/// [`InlineNode::Footnote`] のフィールド。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FootnoteFields {
    #[serde(deserialize_with = "deserialize_non_display_inlines")]
    content: Vec<InlineNode>,
}

/// [`InlineNode::Link`] のフィールド。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LinkFields {
    url: String,
    #[serde(deserialize_with = "deserialize_non_display_inlines")]
    children: Vec<InlineNode>,
}

/// `type` に対応するインラインの読み方。既知のインラインの `type` はここだけに書く。
///
/// 既知かどうかの判定も兼ねる。理由は [`block_reader`] と同じ。
fn inline_reader(node_type: &str) -> Option<InlineReader> {
    let read: InlineReader = match node_type {
        "text" => |value| {
            let TextFields { text, marks } = read_known(value)?;
            Ok(InlineNode::Text { text, marks })
        },
        "math" => |value| {
            let MathFields {
                id,
                display,
                syntax,
                src,
            } = read_known(value)?;
            Ok(InlineNode::Math {
                id,
                display,
                syntax,
                src,
            })
        },
        "hardBreak" => |value| {
            let HardBreakFields {} = read_known(value)?;
            Ok(InlineNode::HardBreak)
        },
        "footnote" => |value| {
            let FootnoteFields { content } = read_known(value)?;
            Ok(InlineNode::Footnote { content })
        },
        "link" => |value| {
            let LinkFields { url, children } = read_known(value)?;
            Ok(InlineNode::Link { url, children })
        },
        "pluginInline" => |value| read_known(value).map(InlineNode::PluginInline),
        _ => return None,
    };
    Some(read)
}

/// `type` が既知のブロックのものかどうか。
///
/// `load` は既知の `type` を [`BlockNode::Unknown`] にしない。Rust で作った `Unknown` がこの形かどうかを、
/// 書き出しで確かめるのに使う（`canonical.rs`）。
pub(crate) fn is_known_block_type(node_type: &str) -> bool {
    block_reader(node_type).is_some()
}

/// `type` が既知のインラインのものかどうか。使い方は [`is_known_block_type`] と同じ。
pub(crate) fn is_known_inline_type(node_type: &str) -> bool {
    inline_reader(node_type).is_some()
}

/// 廃止されたノードの `type`（05 §2、ADR-0011）。未知のノードとして通さず、読み込みエラーにする。
const DEPRECATED_NODE_TYPES: [&str; 2] = ["mathBlock", "mathInline"];

/// 既知のブロックの `type`。JSON Schema で未知のノードから除くのに使う。
///
/// [`block_reader`] と同じ集合であることは、`schema_export` のテストが確かめる。
#[cfg(feature = "json-schema")]
pub(crate) const KNOWN_BLOCK_TYPES: [&str; 13] = [
    "title",
    "heading",
    "paragraph",
    "bulletList",
    "orderedList",
    "blockquote",
    "codeBlock",
    "figure",
    "table",
    "horizontalRule",
    "pageBreak",
    "rawTypst",
    "pluginBlock",
];

/// 既知のインラインの `type`。使い方は [`KNOWN_BLOCK_TYPES`] と同じ。
#[cfg(feature = "json-schema")]
pub(crate) const KNOWN_INLINE_TYPES: [&str; 6] = [
    "text",
    "math",
    "hardBreak",
    "footnote",
    "link",
    "pluginInline",
];

/// 未知のノードの JSON Schema。`type` が文字列のオブジェクトで、既知・廃止済みの `type` を持たないもの。
///
/// 既知の `type` は、置く場所が違っても未知のノードにならない（読み込みエラーになる。05 §2.1）。
/// そのため、ブロックの位置でもインラインの位置でも、既知のブロックとインラインの `type` と廃止済みの `type` を除く。
/// 中身は検査しない（05 §4.3）。
#[cfg(feature = "json-schema")]
fn unknown_node_schema(_generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
    let known: Vec<&str> = KNOWN_BLOCK_TYPES
        .iter()
        .chain(KNOWN_INLINE_TYPES.iter())
        .chain(DEPRECATED_NODE_TYPES.iter())
        .copied()
        .collect();
    schemars::json_schema!({
        "type": "object",
        "properties": {
            "type": {
                "type": "string",
                "not": { "enum": known }
            }
        },
        "required": ["type"]
    })
}

impl<'de> Deserialize<'de> for InlineNode {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        let ty = node_type(&value)?;
        if let Some(read) = inline_reader(ty) {
            return read(value).map_err(D::Error::custom);
        }
        if block_reader(ty).is_some() {
            return Err(D::Error::custom(format!(
                "ブロックのノード {ty} はインラインの位置に置けません"
            )));
        }
        if DEPRECATED_NODE_TYPES.contains(&ty) {
            return Err(D::Error::custom(format!(
                "廃止されたノード {ty} は読み込めません（math を使ってください）"
            )));
        }
        Ok(Self::Unknown(value))
    }
}

/// テキストに付くマーク。
///
/// 宣言の順序が正規形の並び順である（05 §4.2）。`Ord` はこの順序で比べるので、宣言を並べ替えない。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
#[cfg_attr(
    feature = "json-schema",
    schemars(
        description = "テキストに付くマーク。正規形では `bold`・`italic`・`underline`・`strike`・`code` の順に並べ、重複させない（05 §4.2）。"
    )
)]
pub enum TextMark {
    /// 太字。
    Bold,
    /// 斜体。
    Italic,
    /// 下線。
    Underline,
    /// 取り消し線。
    Strike,
    /// インラインコード。
    Code,
}

/// プラグインのインライン。ブロックと違い `id` を持たない。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
pub struct PluginInlineNode {
    /// プラグイン ID（10 §4）。
    pub plugin: String,
    /// プラグインの中でのノードの名前。
    pub node: String,
    /// ノードの属性。中身はプラグインが決めるので、元の JSON のまま持つ。
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    #[cfg_attr(feature = "ts-export", ts(type = "Record<string, unknown>"))]
    pub attrs: Map<String, Value>,
    /// ノードの中身。
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "deserialize_non_display_inlines"
    )]
    #[cfg_attr(
        feature = "json-schema",
        schemars(schema_with = "non_display_inlines_schema")
    )]
    pub children: Vec<InlineNode>,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::{Document, DocumentMeta};

    fn block(value: &Value) -> Result<BlockNode, serde_json::Error> {
        serde_json::from_value(value.clone())
    }

    fn inline(value: &Value) -> Result<InlineNode, serde_json::Error> {
        serde_json::from_value(value.clone())
    }

    /// 読み込み → 書き出しでキーの順序まで変わらないことを確かめて、読んだノードを返す。
    fn assert_block_round_trip(value: &Value) -> BlockNode {
        let node = block(value).unwrap();
        assert_eq!(
            serde_json::to_string(&node).unwrap(),
            serde_json::to_string(value).unwrap()
        );
        node
    }

    fn assert_inline_round_trip(value: &Value) -> InlineNode {
        let node = inline(value).unwrap();
        assert_eq!(
            serde_json::to_string(&node).unwrap(),
            serde_json::to_string(value).unwrap()
        );
        node
    }

    fn with(value: &Value, key: &str, field: Value) -> Value {
        let mut value = value.clone();
        value[key] = field;
        value
    }

    fn without(value: &Value, key: &str) -> Value {
        let mut value = value.clone();
        value.as_object_mut().unwrap().remove(key);
        value
    }

    /// 既知のブロックの最小の形（省略できるキーを持たない）と、必須のキー。
    fn known_blocks() -> Vec<(Value, &'static [&'static str])> {
        vec![
            (
                json!({ "type": "title", "id": "t", "children": [] }),
                &["id", "children"],
            ),
            (
                json!({ "type": "heading", "id": "h", "level": 1, "children": [] }),
                &["id", "level", "children"],
            ),
            (
                json!({ "type": "paragraph", "id": "p", "children": [] }),
                &["id", "children"],
            ),
            (
                json!({ "type": "bulletList", "id": "l", "items": [] }),
                &["id", "items"],
            ),
            (
                json!({ "type": "orderedList", "id": "l", "items": [] }),
                &["id", "items"],
            ),
            (
                json!({ "type": "blockquote", "id": "q", "children": [] }),
                &["id", "children"],
            ),
            (
                json!({ "type": "codeBlock", "id": "c", "src": "" }),
                &["id", "src"],
            ),
            (
                json!({ "type": "figure", "id": "f", "asset": "assets/a.png", "caption": [] }),
                &["id", "asset", "caption"],
            ),
            (
                json!({
                    "type": "table",
                    "id": "t",
                    "rows": [{ "id": "r", "cells": [{ "id": "c", "children": [] }] }]
                }),
                &["id", "rows"],
            ),
            (json!({ "type": "horizontalRule", "id": "r" }), &["id"]),
            (json!({ "type": "pageBreak", "id": "b" }), &["id"]),
            (
                json!({ "type": "rawTypst", "id": "t", "src": "" }),
                &["id", "src"],
            ),
            (
                json!({ "type": "pluginBlock", "id": "x", "plugin": "p", "node": "n" }),
                &["id", "plugin", "node"],
            ),
        ]
    }

    /// 既知のインラインの最小の形と、必須のキー。
    fn known_inlines() -> Vec<(Value, &'static [&'static str])> {
        vec![
            (json!({ "type": "text", "text": "a" }), &["text"]),
            (
                json!({ "type": "math", "id": "m", "syntax": "typst", "src": "" }),
                &["id", "syntax", "src"],
            ),
            (json!({ "type": "hardBreak" }), &[]),
            (json!({ "type": "footnote", "content": [] }), &["content"]),
            (
                json!({ "type": "link", "url": "https://typst.app", "children": [] }),
                &["url", "children"],
            ),
            (
                json!({ "type": "pluginInline", "plugin": "p", "node": "n" }),
                &["plugin", "node"],
            ),
        ]
    }

    #[test]
    fn round_trips_every_known_node() {
        for (value, _) in known_blocks() {
            let node = assert_block_round_trip(&value);
            assert!(!matches!(node, BlockNode::Unknown(_)), "{value}");
        }
        for (value, _) in known_inlines() {
            let node = assert_inline_round_trip(&value);
            assert!(!matches!(node, InlineNode::Unknown(_)), "{value}");
        }
    }

    // 既知のノードの壊れた形は Unknown に落とさない（05 §2.1）
    #[test]
    fn rejects_broken_known_blocks() {
        for (value, required) in known_blocks() {
            assert!(block(&with(&value, "extra", json!(1))).is_err(), "{value}");
            for key in required {
                assert!(block(&without(&value, key)).is_err(), "{value} {key}");
                assert!(
                    block(&with(&value, key, json!({ "x": 1 }))).is_err(),
                    "{value} {key}"
                );
            }
        }
    }

    #[test]
    fn rejects_broken_known_inlines() {
        for (value, required) in known_inlines() {
            assert!(inline(&with(&value, "extra", json!(1))).is_err(), "{value}");
            for key in required {
                assert!(inline(&without(&value, key)).is_err(), "{value} {key}");
                assert!(
                    inline(&with(&value, key, json!({ "x": 1 }))).is_err(),
                    "{value} {key}"
                );
            }
        }
    }

    // 既知の type を置く場所が違うときは、未知のノードとして保持せずエラーにする（05 §2.1）
    #[test]
    fn rejects_known_inlines_in_block_position() {
        let inlines = [
            json!({ "type": "text", "text": "a" }),
            json!({ "type": "text" }),
            json!({ "type": "hardBreak", "x": 1 }),
        ];
        for value in inlines {
            assert!(block(&value).is_err(), "{value}");
            let list = json!({
                "type": "bulletList", "id": "l", "items": [{ "id": "i", "children": [value] }]
            });
            assert!(block(&list).is_err(), "{list}");
            let quote = json!({
                "type": "blockquote", "id": "q", "children": [list["items"][0]["children"][0]]
            });
            assert!(block(&quote).is_err(), "{quote}");
        }
        for (value, _) in known_inlines() {
            assert!(block(&value).is_err(), "{value}");
        }
    }

    #[test]
    fn rejects_known_blocks_in_inline_position() {
        let blocks = [
            json!({ "type": "paragraph", "children": [] }),
            json!({ "type": "heading", "level": 99 }),
        ];
        for value in blocks {
            assert!(inline(&value).is_err(), "{value}");
            let paragraph = json!({ "type": "paragraph", "id": "p", "children": [value] });
            assert!(block(&paragraph).is_err(), "{paragraph}");
        }
        for (value, _) in known_blocks() {
            assert!(inline(&value).is_err(), "{value}");
        }
    }

    #[test]
    fn rejects_broken_list_items() {
        let list = |item: Value| json!({ "type": "bulletList", "id": "l", "items": [item] });
        assert!(block(&list(json!({ "id": "i", "children": [] }))).is_ok());
        assert!(block(&list(json!({ "children": [] }))).is_err());
        assert!(block(&list(json!({ "id": "i" }))).is_err());
        assert!(block(&list(json!({ "id": "i", "children": [], "extra": 1 }))).is_err());
        // 項目は type を持たない
        assert!(
            block(&list(
                json!({ "type": "listItem", "id": "i", "children": [] })
            ))
            .is_err()
        );
    }

    #[test]
    fn heading_level_must_be_in_range() {
        let heading =
            |level: Value| json!({ "type": "heading", "id": "h", "level": level, "children": [] });
        for level in 1..=6 {
            assert_block_round_trip(&heading(json!(level)));
        }
        for level in [json!(0), json!(7), json!(256), json!(-1), json!(1.5)] {
            assert!(block(&heading(level.clone())).is_err(), "{level}");
        }
    }

    #[test]
    fn paragraph_align_accepts_only_known_values() {
        let paragraph = |align: Value| json!({ "type": "paragraph", "id": "p", "align": align, "children": [] });
        for align in ["left", "center", "right", "justify"] {
            assert_block_round_trip(&paragraph(json!(align)));
        }
        assert!(block(&paragraph(json!("start"))).is_err());
        assert!(block(&paragraph(json!("Left"))).is_err());
    }

    #[test]
    fn code_block_keeps_language_and_source_as_written() {
        let value = json!({
            "type": "codeBlock",
            "id": "c",
            "language": "rust",
            "src": "fn main() {\n\t// \"#\" と \\ はそのまま\n}\n"
        });
        let BlockNode::CodeBlock(code) = assert_block_round_trip(&value) else {
            panic!("コードブロックのはず");
        };
        assert_eq!(code.language.as_deref(), Some("rust"));
    }

    #[test]
    fn math_syntax_accepts_only_known_values() {
        let inline_math =
            |syntax: &str| json!({ "type": "math", "id": "m1", "syntax": syntax, "src": "x" });
        let display_math = |syntax: &str| json!({ "type": "math", "id": "m2", "display": true, "syntax": syntax, "src": "x" });
        for syntax in ["typst", "latex", "latex-gui"] {
            assert_inline_round_trip(&inline_math(syntax));
            assert_inline_round_trip(&display_math(syntax));
        }
        for syntax in ["Typst", "tex", "latexGui", "latex_gui", "mathml", ""] {
            assert!(inline(&inline_math(syntax)).is_err(), "{syntax}");
            assert!(inline(&display_math(syntax)).is_err(), "{syntax}");
        }
    }

    // 入力途中や文法エラーの式も、空白や改行を含めて書かれたまま保持する（ADR-0004）
    #[test]
    fn math_keeps_source_as_written() {
        for src in ["\\frac{", "a  +\n b", "#panic(\"x\")", "  ", "x^2 $ y"] {
            let value = json!({ "type": "math", "id": "m", "syntax": "latex", "src": src });
            let InlineNode::Math { src: kept, .. } = assert_inline_round_trip(&value) else {
                panic!("数式のはず");
            };
            assert_eq!(kept, src);
        }
    }

    // `display: false` は出力しない。`display: true` は段落の `children` の直下だけに置ける（05 §2・§4.2、ADR-0011）
    #[test]
    fn math_display_omits_false_and_only_allows_direct_paragraph_children() {
        let with_false = inline(
            &json!({ "type": "math", "id": "m", "display": false, "syntax": "typst", "src": "x" }),
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(&with_false).unwrap(),
            json!({ "type": "math", "id": "m", "syntax": "typst", "src": "x" })
        );

        let display_math =
            json!({ "type": "math", "id": "m", "display": true, "syntax": "typst", "src": "x" });
        let inline_math = json!({ "type": "math", "id": "m", "syntax": "typst", "src": "x" });

        // 段落の直下には置ける（リスト・引用・表のセルの中の段落も同じ）
        assert_block_round_trip(&json!({
            "type": "paragraph", "id": "p", "children": [display_math.clone()]
        }));

        // 表題・見出し・図のキャプション・脚注・リンク・プラグインのインラインには置けない
        for (name, bad, good) in [
            (
                "title",
                json!({ "type": "title", "id": "t", "children": [display_math.clone()] }),
                json!({ "type": "title", "id": "t", "children": [inline_math.clone()] }),
            ),
            (
                "heading",
                json!({ "type": "heading", "id": "h", "level": 1, "children": [display_math.clone()] }),
                json!({ "type": "heading", "id": "h", "level": 1, "children": [inline_math.clone()] }),
            ),
            (
                "figure",
                json!({ "type": "figure", "id": "f", "asset": "assets/a.png", "caption": [display_math.clone()] }),
                json!({ "type": "figure", "id": "f", "asset": "assets/a.png", "caption": [inline_math.clone()] }),
            ),
            (
                "footnote",
                json!({ "type": "paragraph", "id": "p", "children": [{ "type": "footnote", "content": [display_math.clone()] }] }),
                json!({ "type": "paragraph", "id": "p", "children": [{ "type": "footnote", "content": [inline_math.clone()] }] }),
            ),
            (
                "link",
                json!({ "type": "paragraph", "id": "p", "children": [{ "type": "link", "url": "u", "children": [display_math.clone()] }] }),
                json!({ "type": "paragraph", "id": "p", "children": [{ "type": "link", "url": "u", "children": [inline_math.clone()] }] }),
            ),
            (
                "pluginInline",
                json!({ "type": "paragraph", "id": "p", "children": [{ "type": "pluginInline", "plugin": "p", "node": "n", "children": [display_math] }] }),
                json!({ "type": "paragraph", "id": "p", "children": [{ "type": "pluginInline", "plugin": "p", "node": "n", "children": [inline_math] }] }),
            ),
        ] {
            assert!(block(&bad).is_err(), "{name}: display: true を拒否するはず");
            assert_block_round_trip(&good);
        }
    }

    // 廃止された `mathBlock` と `mathInline` は未知のノードにせず読み込みエラーにする（05 §2、ADR-0011）
    #[test]
    fn rejects_deprecated_math_nodes() {
        let old_block = json!({ "type": "mathBlock", "id": "m", "syntax": "typst", "src": "x" });
        let old_inline = json!({ "type": "mathInline", "syntax": "typst", "src": "x" });
        for value in [old_block, old_inline] {
            assert!(block(&value).is_err(), "block: {value}");
            assert!(inline(&value).is_err(), "inline: {value}");
        }
    }

    #[test]
    fn figure_keeps_optional_fields_in_schema_order() {
        let value = json!({
            "type": "figure",
            "id": "f",
            "asset": "assets/fig1.png",
            "width": "60%",
            "align": "left",
            "caption": [{ "type": "text", "text": "図 1" }]
        });
        let BlockNode::Figure(figure) = assert_block_round_trip(&value) else {
            panic!("図のはず");
        };
        assert_eq!(figure.width.as_deref(), Some("60%"));
        assert_eq!(figure.align, FigureAlign::Left);
        assert_block_round_trip(&with(&value, "align", json!("right")));
        for align in ["justify", "Center", "start"] {
            assert!(
                block(&with(&value, "align", json!(align))).is_err(),
                "{align}"
            );
        }
    }

    #[test]
    fn table_cells_keep_spans_and_ids() {
        let value = json!({
            "type": "table",
            "id": "t",
            "headerRows": 1,
            "headerColumns": 1,
            "rows": [
                { "id": "r1", "cells": [
                    { "id": "a", "children": [] },
                    { "id": "b", "colSpan": 2, "children": [
                        { "type": "paragraph", "id": "p", "children": [{ "type": "text", "text": "見出し" }] }
                    ] }
                ] },
                { "id": "r2", "cells": [
                    { "id": "c", "rowSpan": 2, "children": [] },
                    { "id": "d", "colSpan": 2, "rowSpan": 2, "children": [] }
                ] },
                { "id": "r3", "cells": [] }
            ]
        });
        let BlockNode::Table(table) = assert_block_round_trip(&value) else {
            panic!("表のはず");
        };
        assert_eq!(table.header_rows, 1);
        assert_eq!(table.rows[1].cells[1].col_span, 2);
        assert_eq!(table.rows[1].cells[1].row_span, 2);
        assert_eq!(table.rows[0].cells[0].col_span, 1);
    }

    // 既定値のキー（colSpan・rowSpan の 1、headerRows・headerColumns の 0、図の中央）は出さない（05 §4.2）
    #[test]
    fn omits_default_values_of_figure_and_table() {
        let figure = block(&json!({
            "type": "figure", "id": "f", "asset": "a", "align": "center", "caption": []
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(&figure).unwrap(),
            json!({ "type": "figure", "id": "f", "asset": "a", "caption": [] })
        );

        let table = block(&json!({
            "type": "table",
            "id": "t",
            "headerRows": 0,
            "headerColumns": 0,
            "rows": [{ "id": "r", "cells": [{ "id": "c", "colSpan": 1, "rowSpan": 1, "children": [] }] }]
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(&table).unwrap(),
            json!({
                "type": "table",
                "id": "t",
                "rows": [{ "id": "r", "cells": [{ "id": "c", "children": [] }] }]
            })
        );
    }

    /// セルの `(colSpan, rowSpan)`。
    type Span = (Value, Value);

    /// 表の `(headerRows, headerColumns, 各行のセル)`。
    type Shape<'a> = (u32, u32, &'a [&'a [Span]]);

    /// 各行のセルを `(colSpan, rowSpan)` で書いた表。
    fn table(header_rows: u32, header_columns: u32, rows: &[&[Span]]) -> Value {
        let rows: Vec<Value> = rows
            .iter()
            .map(|cells| {
                let cells: Vec<Value> = cells
                    .iter()
                    .map(|(col, row)| {
                        json!({ "id": "c", "colSpan": col, "rowSpan": row, "children": [] })
                    })
                    .collect();
                json!({ "id": "r", "cells": cells })
            })
            .collect();
        json!({
            "type": "table",
            "id": "t",
            "headerRows": header_rows,
            "headerColumns": header_columns,
            "rows": rows
        })
    }

    fn span(col: u32, row: u32) -> Span {
        (json!(col), json!(row))
    }

    #[test]
    fn table_accepts_well_formed_shapes() {
        let shapes: [Shape<'_>; 6] = [
            (0, 0, &[&[span(1, 1)]]),
            (
                0,
                0,
                &[&[span(1, 1), span(1, 1)], &[span(1, 1), span(1, 1)]],
            ),
            // 縦の結合で、下の行の左端と右端が埋まる
            (
                0,
                0,
                &[&[span(1, 2), span(1, 1), span(1, 2)], &[span(1, 1)]],
            ),
            // 全部の位置が上から埋まり、セルの無い行
            (0, 0, &[&[span(2, 2)], &[]]),
            // 縦横に結合したセルの右に、別の縦の結合
            (
                2,
                3,
                &[
                    &[span(3, 1)],
                    &[span(1, 1), span(1, 1), span(1, 1)],
                    &[span(2, 2), span(1, 2)],
                    &[],
                ],
            ),
            // 見出し行の中だけで縦に結合する
            (
                2,
                0,
                &[
                    &[span(1, 2), span(1, 1)],
                    &[span(1, 1)],
                    &[span(1, 1), span(1, 1)],
                ],
            ),
        ];
        for (header_rows, header_columns, rows) in shapes {
            let value = table(header_rows, header_columns, rows);
            assert!(block(&value).is_ok(), "{value}");
        }
    }

    // 表の形の不正は読み込みエラーにする（05 §2）
    // 形の不正は、フィールドの誤りではなく形の検査のエラーになる（検査の抜けを見逃さないため）
    #[test]
    fn table_shape_errors_name_the_problem() {
        let cases: [(Shape<'_>, &str); 7] = [
            ((0, 0, &[]), "1 行以上"),
            (
                (0, 0, &[&[span(1, 1), span(1, 1)], &[span(1, 1)]]),
                "列の数が 1 行目と合いません",
            ),
            (
                (
                    0,
                    0,
                    &[&[span(1, 2), span(1, 1)], &[span(1, 1), span(1, 1)]],
                ),
                "列の数を超えています",
            ),
            (
                (
                    0,
                    0,
                    &[&[span(1, 1), span(1, 1), span(1, 2)], &[span(3, 1)]],
                ),
                "重なっています",
            ),
            ((0, 0, &[&[span(1, 2)]]), "表の外にはみ出しています"),
            ((0, 0, &[&[span(0, 1)]]), "1 以上"),
            ((1, 0, &[&[span(1, 2)], &[]]), "見出し行の外"),
        ];
        for ((header_rows, header_columns, rows), expected) in cases {
            let value = table(header_rows, header_columns, rows);
            let message = block(&value).unwrap_err().to_string();
            assert!(message.contains(expected), "{value}: {message}");
        }
    }

    #[test]
    fn table_rejects_malformed_shapes() {
        let shapes: [Shape<'_>; 14] = [
            // 行が無い、1 行目にセルが無い
            (0, 0, &[]),
            (0, 0, &[&[], &[]]),
            // 行ごとの列の数が合わない
            (0, 0, &[&[span(1, 1), span(1, 1)], &[span(1, 1)]]),
            (0, 0, &[&[span(1, 1)], &[span(1, 1), span(1, 1)]]),
            (0, 0, &[&[span(2, 1)], &[span(1, 1), span(2, 1)]]),
            // 縦の結合が表の下にはみ出す
            (0, 0, &[&[span(1, 2)]]),
            (0, 0, &[&[span(1, 1)], &[span(1, 3)], &[span(1, 1)]]),
            // 縦の結合で埋まった位置の分だけセルが多い
            (
                0,
                0,
                &[&[span(1, 2), span(1, 1)], &[span(1, 1), span(1, 1)]],
            ),
            // 横の結合が、上から縦に結合されたセルと重なる
            (
                0,
                0,
                &[&[span(1, 1), span(1, 1), span(1, 2)], &[span(3, 1)]],
            ),
            // 0 の結合
            (0, 0, &[&[span(0, 1)]]),
            (0, 0, &[&[span(1, 0)]]),
            // 見出しの範囲が表の外、見出しのセルが見出し行の外まで結合する
            (2, 0, &[&[span(1, 1)]]),
            (1, 0, &[&[span(1, 2)], &[]]),
            (0, 2, &[&[span(1, 1)]]),
        ];
        for (header_rows, header_columns, rows) in shapes {
            let value = table(header_rows, header_columns, rows);
            assert!(block(&value).is_err(), "{value}");
        }
        for bad in [json!(-1), json!(1.5), json!("2"), json!(4_294_967_296_u64)] {
            let col = table(0, 0, &[&[(bad.clone(), json!(1))]]);
            assert!(block(&col).is_err(), "{col}");
            let row = table(0, 0, &[&[(json!(1), bad.clone())]]);
            assert!(block(&row).is_err(), "{row}");
        }
    }

    // 列の数に比例するメモリを確保しないので、巨大な結合でもすぐに終わる
    #[test]
    fn table_with_huge_spans_is_checked_without_allocation() {
        let value = table(
            0,
            0,
            &[
                &[span(u32::MAX, 1), span(u32::MAX, 2)],
                &[span(u32::MAX, 1)],
            ],
        );
        assert!(block(&value).is_ok());
    }

    #[test]
    fn table_rows_and_cells_reject_broken_fields() {
        let base = table(0, 0, &[&[span(1, 1)]]);
        let without_in = |path: &[&str], key: &str| {
            let mut value = base.clone();
            let mut target = &mut value;
            for step in path {
                target = match step.parse::<usize>() {
                    Ok(index) => &mut target[index],
                    Err(_) => &mut target[*step],
                };
            }
            target.as_object_mut().unwrap().remove(key);
            value
        };
        assert!(block(&without_in(&["rows", "0"], "id")).is_err());
        assert!(block(&without_in(&["rows", "0"], "cells")).is_err());
        assert!(block(&without_in(&["rows", "0", "cells", "0"], "id")).is_err());
        assert!(block(&without_in(&["rows", "0", "cells", "0"], "children")).is_err());

        let mut extra = base.clone();
        extra["rows"][0]["cells"][0]["header"] = json!(true);
        assert!(block(&extra).is_err());
        let mut extra = base.clone();
        extra["rows"][0]["height"] = json!("1em");
        assert!(block(&extra).is_err());
        // セルの中もブロックの規則に従う
        let mut inline_in_cell = base;
        inline_in_cell["rows"][0]["cells"][0]["children"] =
            json!([{ "type": "text", "text": "a" }]);
        assert!(block(&inline_in_cell).is_err());
    }

    #[test]
    fn marks_are_known_values_only() {
        let text = |marks: Value| json!({ "type": "text", "text": "a", "marks": marks });
        assert_inline_round_trip(&text(json!([
            "bold",
            "italic",
            "underline",
            "strike",
            "code"
        ])));
        assert!(inline(&text(json!(["highlight"]))).is_err());
        assert!(inline(&text(json!(["Bold"]))).is_err());
        assert!(inline(&text(json!([{ "type": "bold" }]))).is_err());
        assert!(inline(&text(json!("bold"))).is_err());
    }

    // 並び順を直すのは正規形の書き出し（#103）なので、読み込みでは変えない。
    // 正規形の照合（05 §4.4）が外部ツールの出力を見分けられるようにするためである
    #[test]
    fn keeps_mark_order_as_written() {
        let value = json!({ "type": "text", "text": "a", "marks": ["code", "bold"] });
        assert_inline_round_trip(&value);
    }

    // #103 が `sort` で正規形の並びにできること
    #[test]
    fn mark_order_follows_the_declaration() {
        let mut marks = vec![
            TextMark::Code,
            TextMark::Strike,
            TextMark::Underline,
            TextMark::Italic,
            TextMark::Bold,
        ];
        marks.sort();
        assert_eq!(
            marks,
            [
                TextMark::Bold,
                TextMark::Italic,
                TextMark::Underline,
                TextMark::Strike,
                TextMark::Code
            ]
        );
    }

    // 既定値のキーは出さない（05 §4.2）
    #[test]
    fn omits_default_values() {
        let text = inline(&json!({ "type": "text", "text": "a", "marks": [] })).unwrap();
        assert_eq!(
            serde_json::to_value(&text).unwrap(),
            json!({ "type": "text", "text": "a" })
        );

        let plugin = inline(&json!({
            "type": "pluginInline", "plugin": "p", "node": "n", "attrs": {}, "children": []
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(&plugin).unwrap(),
            json!({ "type": "pluginInline", "plugin": "p", "node": "n" })
        );

        let plugin = block(&json!({
            "type": "pluginBlock", "id": "x", "plugin": "p", "node": "n", "attrs": {}, "children": []
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(&plugin).unwrap(),
            json!({ "type": "pluginBlock", "id": "x", "plugin": "p", "node": "n" })
        );
    }

    #[test]
    fn nests_lists_through_item_children() {
        let value = json!({
            "type": "bulletList",
            "id": "outer",
            "items": [{
                "id": "item",
                "children": [
                    { "type": "paragraph", "id": "p", "children": [] },
                    {
                        "type": "orderedList",
                        "id": "inner",
                        "items": [{ "id": "inner-item", "children": [] }]
                    }
                ]
            }]
        });
        let BlockNode::BulletList(list) = assert_block_round_trip(&value) else {
            panic!("箇条書きのはず");
        };
        assert!(matches!(
            list.items[0].children[1],
            BlockNode::OrderedList(_)
        ));
    }

    // 入れ子の中の未知のノードも消えない。壊れた既知のノードは入れ子の中でもエラーになる
    #[test]
    fn nested_blocks_follow_the_same_rules() {
        let wrappers: [fn(&Value) -> Value; 4] = [
            |child| json!({ "type": "blockquote", "id": "q", "children": [child] }),
            |child| {
                json!({
                    "type": "table", "id": "t",
                    "rows": [{ "id": "r", "cells": [{ "id": "c", "children": [child] }] }]
                })
            },
            |child| json!({ "type": "bulletList", "id": "l", "items": [{ "id": "i", "children": [child] }] }),
            |child| json!({ "type": "pluginBlock", "id": "x", "plugin": "p", "node": "n", "children": [child] }),
        ];
        let unknown = json!({ "type": "ext.sample.box", "zeta": 1, "alpha": 2 });
        let broken = json!({ "type": "paragraph", "id": "p" });
        for wrap in wrappers {
            assert_block_round_trip(&wrap(&unknown));
            assert!(block(&wrap(&broken)).is_err());
        }
    }

    #[test]
    fn nested_inlines_follow_the_same_rules() {
        let wrappers: [fn(&Value) -> Value; 3] = [
            |child| json!({ "type": "link", "url": "u", "children": [child] }),
            |child| json!({ "type": "footnote", "content": [child] }),
            |child| json!({ "type": "pluginInline", "plugin": "p", "node": "n", "children": [child] }),
        ];
        let unknown = json!({ "type": "ext.sample.chip", "zeta": 1, "alpha": 2 });
        let broken = json!({ "type": "text" });
        for wrap in wrappers {
            assert_inline_round_trip(&wrap(&unknown));
            assert!(inline(&wrap(&broken)).is_err());
        }
        // 図のキャプションはブロックの中のインラインの並び
        let figure = |child: &Value| json!({ "type": "figure", "id": "f", "asset": "a", "caption": [child] });
        assert_block_round_trip(&figure(&unknown));
        assert!(block(&figure(&broken)).is_err());
        assert!(
            block(&figure(
                &json!({ "type": "paragraph", "id": "p", "children": [] })
            ))
            .is_err()
        );
    }

    /// ブロックを `open` と `close` で `depth` 段に入れ子にした文書を、1 MB のスタックのスレッドで `load` する。
    /// テストの既定のスタックは大きいので、それでは 1 MB で足りることを守れない。
    fn load_nested_on_small_stack(
        open: &str,
        close: &str,
        depth: usize,
    ) -> Result<(), crate::TepstError> {
        let open = open.repeat(depth);
        let leaf = r#"{"type":"paragraph","id":"p","children":[{"type":"text","text":"a"}]}"#;
        let close = close.repeat(depth);
        let empty = Document::new(
            DocumentMeta::new("2026-10-30T02:00:00Z", "tepst/1.0.0"),
            vec![],
        );
        let json = serde_json::to_string(&empty)
            .unwrap()
            .replace(r#""body":[]"#, &format!(r#""body":[{open}{leaf}{close}]"#));
        std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(move || crate::load(&json).map(|_| ()))
            .unwrap()
            .join()
            .unwrap()
    }

    // JSON の入れ子の上限（`load` の解析が 128 段で止める）まで、読み込みでスタックを使い切らない。
    // 1 段で使うスタックが最も多い pluginBlock で確かめる
    #[test]
    fn loads_blocks_nested_up_to_the_parser_limit() {
        let open = r#"{"type":"pluginBlock","id":"x","plugin":"p","node":"n","children":["#;
        assert_eq!(load_nested_on_small_stack(open, "]}", 61), Ok(()));
        assert!(load_nested_on_small_stack(open, "]}", 62).is_err());
    }

    // 表のセルの中の表も同じ。1 段で JSON の入れ子を 6 段使う
    #[test]
    fn loads_tables_nested_up_to_the_parser_limit() {
        let open = r#"{"type":"table","id":"t","rows":[{"id":"r","cells":[{"id":"c","children":["#;
        assert_eq!(load_nested_on_small_stack(open, "]}]}]}", 20), Ok(()));
        assert!(load_nested_on_small_stack(open, "]}]}]}", 21).is_err());
    }

    // プラグインの属性は中身を解釈せず、キーの順序を保つ
    #[test]
    fn plugin_attrs_are_kept_as_they_are() {
        let value = json!({
            "type": "pluginBlock",
            "id": "x",
            "plugin": "theorem-box",
            "node": "theorem",
            "attrs": { "zeta": { "type": "paragraph" }, "alpha": [1, null] }
        });
        assert_block_round_trip(&value);
    }
}
