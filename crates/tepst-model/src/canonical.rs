// 初版: Claude Code / claude-sonnet-5-5 / 2026-11-05 (#103)

//! `document.json` の正規形の書き出し（`docs/05_document_model.md` §4.2）。
//!
//! `document.json` を書き出す処理はここ 1 か所だけにする。出力は、スキーマで型を決めた値については
//! `JSON.stringify(doc, null, 2) + "\n"` と同じ文字列になる。
//!
//! 書き出しの前に文書を正規形に整える。整えるのは、空のテキストノードの削除、書式が同じ隣り合う
//! テキストノードの結合、マークの並べ替えと重複の除去、空の `language` の省略である。
//! 既定値のキーを出さないことと、キーの順序は、型の `Serialize` が受け持つ。
//!
//! # `JSON.stringify` と一致しない値
//!
//! プラグインのノードの `attrs` と未知のノードの中は、スキーマが型を決めないので、読み込んだ値を
//! `serde_json` の表記のまま書く。次の値は `JSON.stringify` と違う文字列になる（05 §4.2 の例外）。
//!
//! | 値 | この関数 | `JSON.stringify` |
//! |---|---|---|
//! | 小数点の付いた整数 `1.0`・`1E5` | `1.0`・`100000.0` | `1`・`100000` |
//! | 負のゼロ `-0.0` | `-0.0` | `0` |
//! | `1e16` 以上の小数 | `1e+16` | `10000000000000000` |
//! | 2^53 を超える整数 `9007199254740993` | そのまま | `9007199254740992`（丸める） |
//! | 整数に見えるキー `{"b":…,"2":…,"1":…}` | 元の順序のまま | `"1"`・`"2"`・`"b"` の順 |
//! | 絶対値が `1e-6` 以上 `1e-5` 未満の数 `0.000001` | `1e-6` | `0.000001` |
//! | 2^64 以上か -2^63 未満で、絶対値が `1e21` 未満の整数 `123456789012345680000` | `1.2345678901234568e+20` | `123456789012345680000` |
//!
//! 出力を `JSON.stringify` に合わせないのは、キーの順序を合わせると未知のノードの元の順序を保てなく
//! なり（05 §2.1）、数の表記を合わせるには JavaScript の数の書式を実装する必要があるためである。
//! スキーマの数値は 2^32 未満の整数だけなので、この違いは `attrs` と未知のノードの中にしか現れない。
//!
//! 表の上の 5 行は、`JSON.stringify` で書いたファイルを読んで書き直しても表記が変わらない
//! （`1` は `1`、`10000000000000000` は整数のまま）。下の 2 行は、`JSON.stringify` で書いたファイルでも
//! 書き直すと表記が変わるので、05 §4.4 の照合で外部ツールの印になる。どの行も、Tepst が書いたファイルを
//! 読んで書き直したときは変わらない。小数は読み直しても値が変わらない（`serde_json` の `float_roundtrip`）。

use std::fmt::Display;

use crate::document::Document;
use crate::error::TepstError;
use crate::node::{
    BlockNode, BlockquoteBlock, CodeBlockNode, FigureBlock, HeadingBlock, InlineNode, ListBlock,
    ListItem, ParagraphBlock, PluginBlockNode, PluginInlineNode, TableBlock, TableCell, TableRow,
    TitleBlock, is_known_block_type, is_known_inline_type,
};

/// 文書の保存形式（05 §4.1）。`document.json` の中身が違うのは `meta.updatedAt` だけである。
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub enum DocumentFormat {
    /// パッケージ形式（`.tepst`）。`meta.updatedAt` を持つ。
    ///
    /// [`write_canonical`] は `meta.updated_at` を文書にあるまま書き、時刻を自分では入れない
    /// （`tepst-model` は時刻を読めない。02 §8 の 1）。保存の時刻は呼び出し側が入れてから渡す。
    Package,
    /// フォルダ形式（`*.tepst/`）。`meta.updatedAt` を持たない。
    Folder,
}

/// 正規形に整える前に受け付ける入れ子の深さの上限（ノードの段数。本文の直下が 1 段）。
///
/// ノードは 1 段ごとに JSON を 2 段以上深くする（オブジェクトと、その `children` などの配列）。
/// `d` 段目のノードのオブジェクトは JSON で `2d + 1` 段目以上にあり、読み込める JSON の深さは
/// [`JSON_DEPTH_LIMIT`] 段なので、64 段目のノードがあれば既に読めない。
/// この上限は正確な判定ではなく、深すぎる文書で再帰がスタックを使い切るのを防ぐためのものである。
/// 読めるかどうかは書き出した後に [`load`](crate::load) で確かめるので、上限には余裕を持たせてある。
const MAX_NODE_DEPTH: usize = 64;

/// 読み込める JSON の深さ（`serde_json` の上限）。
const JSON_DEPTH_LIMIT: usize = 128;

/// 書き出しを止めたときのエラーの文言の前半（読み込めない文書）。原因は後ろに続ける。
const UNREADABLE: &str = "保存しても読み込めない文書です";

/// 書き出しを止めたときのエラーの文言の前半（読み直すと形が変わる文書）。原因は後ろに続ける。
const UNSTABLE: &str = "保存すると、読み直したときに形が変わる文書です";

/// 文書を `document.json` の正規形の文字列に書き出す。
///
/// 末尾に改行を 1 つ付ける。`format` が [`DocumentFormat::Folder`] なら `meta.updatedAt` を落とす。
/// [`DocumentFormat::Package`] なら `meta.updated_at` をそのまま書く（保存の時刻は呼び出し側が入れる）。
///
/// # コスト
///
/// コストの大半は、確かめのための読み直し（[`load`](crate::load) と同じ処理）である。
/// release で 15 MB の文書（引用 3 段の中に段落 2 万個）を書き出すと、全体の約 330 ms のうち読み直しが
/// 約 250 ms、直列化が約 40 ms、正規化が約 40 ms だった（2026-11-05 の実測）。数百 KB の文書なら数 ms である。
/// `Unknown` の `type` の確かめは `Unknown` の数に比例するだけで、ほぼ増えない。
/// 自動保存の頻度を決めるときは、この比率を前提にする。
///
/// # Errors
///
/// 次の文書は書き出さずに [`TepstError::InvalidDocument`] を返す。
///
/// - 書き出した文字列を [`load`](crate::load) で読めない文書。`message` は「保存しても読み込めない
///   文書です: 」に原因が続く。入れ子が深すぎる文書（読める上限は JSON の深さで 128 段。リストなら 30 段）の
///   ほか、Rust で直接作った不正な文書（見出しの `level` が範囲外、表のセルの結合が壊れているなど）が当たる。
/// - Rust で直接作った `Unknown` に、その位置の既知の `type`（ブロックの位置の `paragraph` など）が入った
///   文書。`load` は既知の `type` を `Unknown` にしないので、読み直すと既知のノードになり、書き出すたびに
///   形が変わる。`message` は「保存すると、読み直したときに形が変わる文書です: 」に原因が続く。
pub fn write_canonical(doc: &Document, format: DocumentFormat) -> Result<String, TepstError> {
    let mut canonical = Document {
        schema_version: doc.schema_version,
        meta: doc.meta.clone(),
        settings: doc.settings.clone(),
        body: blocks(&doc.body, 1)?,
    };
    if format == DocumentFormat::Folder {
        canonical.meta.updated_at = None;
    }

    let mut text = serde_json::to_string_pretty(&canonical)?;
    text.push('\n');
    // 読み込めない文書を保存しない。`load` と同じ検査（JSON の深さ・スキーマ版・型と値の範囲）で確かめる
    let value = serde_json::from_str(&text).map_err(|err| {
        if err.is_syntax() {
            // 書き出した文字列は JSON として正しいので、解析の失敗は深さの上限だけである。
            // エラーの行と列は、書き出さなかった文字列の中の位置でユーザーには意味が無いので、出さない
            unreadable(format!(
                "ノードの入れ子が深すぎます（JSON で {JSON_DEPTH_LIMIT} 段を超えています）"
            ))
        } else {
            unreadable(err)
        }
    })?;
    crate::migration::load_value(value).map_err(|err| match err {
        TepstError::InvalidDocument { message } => unreadable(message),
        other => unreadable(other),
    })?;
    Ok(text)
}

fn unreadable(cause: impl Display) -> TepstError {
    TepstError::InvalidDocument {
        message: format!("{UNREADABLE}: {cause}"),
    }
}

fn too_deep() -> TepstError {
    unreadable(format!(
        "ノードの入れ子が深すぎます（ノードで {MAX_NODE_DEPTH} 段を超えています）"
    ))
}

/// `Unknown` の中身が、その位置の既知のノードなら止める（読み直すと既知のノードになるため）。
///
/// 別の位置の既知の `type` と、`type` が文字列でない値は、ここでは通し、書き出した後の読み直しで止める。
fn check_unknown(value: &serde_json::Value, is_known: fn(&str) -> bool) -> Result<(), TepstError> {
    match value.get("type").and_then(serde_json::Value::as_str) {
        Some(ty) if is_known(ty) => Err(TepstError::InvalidDocument {
            message: format!(
                "{UNSTABLE}: 未知のノード（Unknown）に既知の type「{ty}」が入っています"
            ),
        }),
        _ => Ok(()),
    }
}

/// ブロックの並びを整える。`depth` は、この並びの要素の段数（本文の要素は 1）。
///
/// 元の文書を借りたまま、新しい文書を組み立てる。複製するのは中にノードを持たない値だけで、
/// 部分木を丸ごと複製してから捨てることはしない。所有権を受け取って移す書き方にしないのは、
/// 深すぎる文書で止めたときに、残りの部分木の解放が再帰の深いところで走り、スタックを使い切るためである。
fn blocks(list: &[BlockNode], depth: usize) -> Result<Vec<BlockNode>, TepstError> {
    if depth > MAX_NODE_DEPTH {
        return Err(too_deep());
    }
    list.iter().map(|node| block(node, depth)).collect()
}

fn block(node: &BlockNode, depth: usize) -> Result<BlockNode, TepstError> {
    let next = depth + 1;
    Ok(match node {
        BlockNode::Title(title) => BlockNode::Title(TitleBlock {
            id: title.id.clone(),
            children: inlines(&title.children, next)?,
        }),
        BlockNode::Heading(heading) => BlockNode::Heading(HeadingBlock {
            id: heading.id.clone(),
            level: heading.level,
            children: inlines(&heading.children, next)?,
        }),
        BlockNode::Paragraph(paragraph) => BlockNode::Paragraph(ParagraphBlock {
            id: paragraph.id.clone(),
            align: paragraph.align,
            children: inlines(&paragraph.children, next)?,
        }),
        BlockNode::BulletList(list) => BlockNode::BulletList(list_block(list, next)?),
        BlockNode::OrderedList(list) => BlockNode::OrderedList(list_block(list, next)?),
        BlockNode::Blockquote(quote) => BlockNode::Blockquote(BlockquoteBlock {
            id: quote.id.clone(),
            children: blocks(&quote.children, next)?,
        }),
        // 空の `language` は「言語が無い」と同じ意味なので、既定値として省く（05 §4.2）
        BlockNode::CodeBlock(code) => BlockNode::CodeBlock(CodeBlockNode {
            language: code
                .language
                .clone()
                .filter(|language| !language.is_empty()),
            ..code.clone()
        }),
        BlockNode::Figure(figure) => BlockNode::Figure(FigureBlock {
            id: figure.id.clone(),
            asset: figure.asset.clone(),
            width: figure.width.clone(),
            align: figure.align,
            caption: inlines(&figure.caption, next)?,
        }),
        BlockNode::Table(table) => BlockNode::Table(TableBlock {
            id: table.id.clone(),
            header_rows: table.header_rows,
            header_columns: table.header_columns,
            rows: table
                .rows
                .iter()
                .map(|row| table_row(row, next))
                .collect::<Result<_, _>>()?,
        }),
        BlockNode::PluginBlock(plugin) => BlockNode::PluginBlock(PluginBlockNode {
            id: plugin.id.clone(),
            plugin: plugin.plugin.clone(),
            node: plugin.node.clone(),
            attrs: plugin.attrs.clone(),
            children: blocks(&plugin.children, next)?,
        }),
        // 未知のノードは元のまま保つ。ただし中身が既知のブロックなら止める
        BlockNode::Unknown(value) => {
            check_unknown(value, is_known_block_type)?;
            node.clone()
        }
        // 次のノードは中にノードを持たず、既定値のキーも持たない
        BlockNode::HorizontalRule { .. } | BlockNode::PageBreak { .. } | BlockNode::RawTypst(_) => {
            node.clone()
        }
    })
}

fn list_block(list: &ListBlock, depth: usize) -> Result<ListBlock, TepstError> {
    let items = list
        .items
        .iter()
        .map(|item| {
            Ok(ListItem {
                id: item.id.clone(),
                children: blocks(&item.children, depth + 1)?,
            })
        })
        .collect::<Result<_, TepstError>>()?;
    Ok(ListBlock {
        id: list.id.clone(),
        items,
    })
}

fn table_row(row: &TableRow, depth: usize) -> Result<TableRow, TepstError> {
    let cells = row
        .cells
        .iter()
        .map(|cell| {
            Ok(TableCell {
                id: cell.id.clone(),
                col_span: cell.col_span,
                row_span: cell.row_span,
                children: blocks(&cell.children, depth + 2)?,
            })
        })
        .collect::<Result<_, TepstError>>()?;
    Ok(TableRow {
        id: row.id.clone(),
        cells,
    })
}

/// インラインの並びを整える。
///
/// 空のテキストを捨ててから、マークが同じ隣り合うテキストを結合する。
fn inlines(list: &[InlineNode], depth: usize) -> Result<Vec<InlineNode>, TepstError> {
    if depth > MAX_NODE_DEPTH {
        return Err(too_deep());
    }
    let mut out: Vec<InlineNode> = Vec::with_capacity(list.len());
    for node in list {
        match node {
            InlineNode::Text { text, .. } if text.is_empty() => {}
            InlineNode::Text { text, marks } => {
                // `TextMark` の `Ord` は宣言順（05 §4.2 の並び順）
                let mut marks = marks.clone();
                marks.sort_unstable();
                marks.dedup();
                if let Some(InlineNode::Text {
                    text: previous,
                    marks: previous_marks,
                }) = out.last_mut()
                    && *previous_marks == marks
                {
                    previous.push_str(text);
                } else {
                    out.push(InlineNode::Text {
                        text: text.clone(),
                        marks,
                    });
                }
            }
            InlineNode::Footnote { content } => out.push(InlineNode::Footnote {
                content: inlines(content, depth + 1)?,
            }),
            InlineNode::Link { url, children } => out.push(InlineNode::Link {
                url: url.clone(),
                children: inlines(children, depth + 1)?,
            }),
            InlineNode::PluginInline(plugin) => {
                out.push(InlineNode::PluginInline(PluginInlineNode {
                    plugin: plugin.plugin.clone(),
                    node: plugin.node.clone(),
                    attrs: plugin.attrs.clone(),
                    children: inlines(&plugin.children, depth + 1)?,
                }));
            }
            // 未知のノードは元のまま保つ。ただし中身が既知のインラインなら止める
            InlineNode::Unknown(value) => {
                check_unknown(value, is_known_inline_type)?;
                out.push(node.clone());
            }
            InlineNode::Math { .. } | InlineNode::HardBreak => out.push(node.clone()),
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::load;
    use crate::node::TextMark;

    /// 名前・手で整形した入力（`tests/fixtures/v1`）・正規形（`tests/fixtures/canonical`）・
    /// 正規化で中身が変わるか。
    ///
    /// 中身が変わらない fixtures の正規形は、入力に `JSON.stringify(JSON.parse(入力), null, 2)` をかけて
    /// 改行を 1 つ足して作ってある。`normalize` は正規化で変わる入力（結合されるテキスト・空のテキスト・
    /// 並びの違うマーク・重複したマーク・空の `language`。どれもコンテナの中にも置く）である。その正規形は
    /// この関数の出力を、05 §4.2 の規則のとおりに正規化されていることを目で確かめてから置いた
    /// （JSON.stringify の出力と一致することは canonical.test.ts が確かめる）。
    macro_rules! fixture {
        ($name:literal, $normalizes:literal) => {
            (
                $name,
                include_str!(concat!("../tests/fixtures/v1/", $name, ".json")),
                include_str!(concat!("../tests/fixtures/canonical/", $name, ".json")),
                $normalizes,
            )
        };
    }

    // `escapes` は、文字列のエスケープ（制御文字・`"`・`\`・`/`）と、エスケープしない文字
    // （DEL・U+0085・U+2028・U+2029・U+FEFF・U+10FFFF など）を、`meta`・テキスト・コード・`attrs` に置いた文書
    const FIXTURES: [(&str, &str, &str, bool); 7] = [
        fixture!("paragraph", false),
        fixture!("escapes", false),
        fixture!("settings", false),
        fixture!("text-nodes", false),
        fixture!("unknown-nodes", false),
        fixture!("math-figure-table", false),
        fixture!("normalize", true),
    ];

    fn text(text: &str, marks: &[TextMark]) -> InlineNode {
        InlineNode::Text {
            text: text.into(),
            marks: marks.to_vec(),
        }
    }

    fn paragraph(children: Vec<InlineNode>) -> BlockNode {
        BlockNode::Paragraph(ParagraphBlock {
            id: "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d".into(),
            align: None,
            children,
        })
    }

    fn doc_with(body: Vec<BlockNode>) -> Document {
        let meta = crate::DocumentMeta::new("2026-10-30T02:00:00Z", "tepst/1.0.0");
        Document::new(meta, body)
    }

    fn written_children(doc: &Document) -> Vec<InlineNode> {
        let out = write_canonical(doc, DocumentFormat::Package).unwrap();
        match load(&out).unwrap().body.as_slice() {
            [BlockNode::Paragraph(p)] => p.children.clone(),
            other => panic!("段落が 1 つだけのはず: {other:?}"),
        }
    }

    // 契約: 正規形のファイルは JSON.stringify の出力である（packages/platform の canonical.test.ts が
    // 同じファイルを JSON.stringify で書き直して同じになることを確かめる）。Rust の出力もそれと一致する
    #[test]
    fn fixtures_are_written_in_the_canonical_form() {
        for (name, input, canonical, normalizes) in FIXTURES {
            let out = write_canonical(&load(input).unwrap(), DocumentFormat::Package).unwrap();
            assert_eq!(out, canonical, "{name}");
            let again = write_canonical(&load(canonical).unwrap(), DocumentFormat::Package);
            assert_eq!(again.unwrap(), canonical, "{name}");
            // 正規化で変わる入力は、整形し直しただけでは正規形にならない（整形の違いしか無い組と区別する）
            let value: serde_json::Value = serde_json::from_str(input).unwrap();
            let reformatted = format!("{}\n", serde_json::to_string_pretty(&value).unwrap());
            assert_eq!(reformatted != canonical, normalizes, "{name}");
        }
    }

    // 上の一覧が fixtures のディレクトリと食い違わない（足したファイルが契約テストから漏れない）
    #[test]
    fn fixture_list_matches_the_directories() {
        let names_in = |dir: &str| {
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(dir);
            let mut names: Vec<String> = std::fs::read_dir(&path)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        };
        let mut listed: Vec<String> = FIXTURES
            .iter()
            .map(|(name, ..)| format!("{name}.json"))
            .collect();
        listed.sort();
        assert_eq!(names_in("tests/fixtures/v1"), listed);
        assert_eq!(names_in("tests/fixtures/canonical"), listed);
    }

    #[test]
    fn ends_with_one_newline_and_keeps_non_ascii() {
        let out = write_canonical(
            &doc_with(vec![paragraph(vec![text("日本語 \u{1F600}", &[])])]),
            DocumentFormat::Package,
        )
        .unwrap();
        assert!(out.ends_with("}\n") && !out.ends_with("\n\n"));
        assert!(out.contains("日本語 \u{1F600}"), "{out}");
        assert!(!out.contains("\\u"), "{out}");
        assert!(!out.contains('\r') && !out.starts_with('\u{feff}'));
    }

    #[test]
    fn merges_adjacent_text_with_the_same_marks() {
        let doc = doc_with(vec![paragraph(vec![
            text("あ", &[TextMark::Bold]),
            text("", &[TextMark::Italic]),
            text("い", &[TextMark::Bold]),
            text("う", &[]),
            text("え", &[TextMark::Bold]),
        ])]);
        assert_eq!(
            written_children(&doc),
            vec![
                text("あい", &[TextMark::Bold]),
                text("う", &[]),
                text("え", &[TextMark::Bold]),
            ]
        );
    }

    #[test]
    fn drops_empty_text_and_merges_across_it() {
        let doc = doc_with(vec![paragraph(vec![
            text("", &[]),
            text("a", &[]),
            text("", &[TextMark::Code]),
            text("b", &[]),
            InlineNode::HardBreak,
            text("", &[]),
        ])]);
        assert_eq!(
            written_children(&doc),
            vec![text("ab", &[]), InlineNode::HardBreak]
        );
        let empty = doc_with(vec![paragraph(vec![text("", &[])])]);
        assert_eq!(written_children(&empty), vec![]);
    }

    // マークの順序は宣言順に固定し、重複は 1 つにする。順序違いのテキストは同じ書式として結合する
    #[test]
    fn sorts_and_dedups_marks() {
        let doc = doc_with(vec![paragraph(vec![
            text("a", &[TextMark::Code, TextMark::Bold, TextMark::Bold]),
            text("b", &[TextMark::Bold, TextMark::Code]),
            text("c", &[TextMark::Strike, TextMark::Italic]),
        ])]);
        assert_eq!(
            written_children(&doc),
            vec![
                text("ab", &[TextMark::Bold, TextMark::Code]),
                text("c", &[TextMark::Italic, TextMark::Strike]),
            ]
        );
    }

    #[test]
    fn normalizes_nested_inlines_and_blocks() {
        let inner = vec![text("x", &[]), text("y", &[])];
        let merged = vec![text("xy", &[])];
        let link = InlineNode::Link {
            url: "https://example.com/".into(),
            children: inner.clone(),
        };
        let footnote = InlineNode::Footnote { content: inner };
        let quote = BlockNode::Blockquote(BlockquoteBlock {
            id: "b".into(),
            children: vec![paragraph(vec![link, footnote])],
        });
        let out = write_canonical(&doc_with(vec![quote]), DocumentFormat::Package).unwrap();
        let loaded = load(&out).unwrap();
        let [BlockNode::Blockquote(quote)] = loaded.body.as_slice() else {
            panic!("引用が 1 つだけのはず");
        };
        let [BlockNode::Paragraph(p)] = quote.children.as_slice() else {
            panic!("段落のはず");
        };
        assert_eq!(
            p.children,
            vec![
                InlineNode::Link {
                    url: "https://example.com/".into(),
                    children: merged.clone()
                },
                InlineNode::Footnote { content: merged },
            ]
        );
    }

    // 空の `language` は、言語が無いのと同じ出力にする
    #[test]
    fn omits_empty_language() {
        for (language, expect_key) in [(Some(""), false), (None, false), (Some("rust"), true)] {
            let doc = doc_with(vec![BlockNode::CodeBlock(CodeBlockNode {
                id: "c".into(),
                language: language.map(Into::into),
                src: "x".into(),
            })]);
            let out = write_canonical(&doc, DocumentFormat::Package).unwrap();
            assert_eq!(out.contains("\"language\""), expect_key, "{out}");
        }
    }

    #[test]
    fn folder_format_drops_updated_at_only() {
        let mut doc = doc_with(vec![]);
        doc.meta.updated_at = Some("2026-10-31T00:00:00Z".into());
        let package = write_canonical(&doc, DocumentFormat::Package).unwrap();
        let folder = write_canonical(&doc, DocumentFormat::Folder).unwrap();
        let line = "    \"updatedAt\": \"2026-10-31T00:00:00Z\",\n";
        assert!(package.contains(line), "{package}");
        assert!(!folder.contains("updatedAt"));
        assert_eq!(package.replace(line, ""), folder);
    }

    // `"updatedAt": null` は読み込めて、書き出すとキーが消える
    #[test]
    fn null_updated_at_is_written_without_the_key() {
        let mut value: serde_json::Value = serde_json::from_str(FIXTURES[0].1).unwrap();
        value["meta"]["updatedAt"] = json!(null);
        let doc = load(&value.to_string()).unwrap();
        assert_eq!(doc.meta.updated_at, None);
        let out = write_canonical(&doc, DocumentFormat::Package).unwrap();
        assert!(!out.contains("updatedAt"), "{out}");
    }

    #[test]
    fn output_is_stable_when_written_again() {
        let doc = doc_with(vec![paragraph(vec![
            text("a", &[TextMark::Code, TextMark::Bold]),
            text("b", &[TextMark::Bold, TextMark::Code]),
        ])]);
        let first = write_canonical(&doc, DocumentFormat::Package).unwrap();
        let second = write_canonical(&load(&first).unwrap(), DocumentFormat::Package).unwrap();
        assert_eq!(first, second);
    }

    /// 結合と並べ替えで `[x(code, bold), "", y(bold, code, bold)]` → `[xy(bold, code)]` になる並び。
    fn unmerged() -> Vec<InlineNode> {
        vec![
            text("x", &[TextMark::Code, TextMark::Bold]),
            text("", &[]),
            text("y", &[TextMark::Bold, TextMark::Code, TextMark::Bold]),
        ]
    }

    fn merged() -> Vec<InlineNode> {
        vec![text("xy", &[TextMark::Bold, TextMark::Code])]
    }

    fn written_body(body: Vec<BlockNode>) -> Vec<BlockNode> {
        let out = write_canonical(&doc_with(body), DocumentFormat::Package).unwrap();
        load(&out).unwrap().body
    }

    fn plugin_inline(children: Vec<InlineNode>) -> InlineNode {
        InlineNode::PluginInline(PluginInlineNode {
            plugin: "p".into(),
            node: "n".into(),
            attrs: serde_json::Map::new(),
            children,
        })
    }

    fn plugin_block(children: Vec<BlockNode>) -> BlockNode {
        BlockNode::PluginBlock(PluginBlockNode {
            id: "b".into(),
            plugin: "p".into(),
            node: "n".into(),
            attrs: serde_json::Map::new(),
            children,
        })
    }

    fn figure(caption: Vec<InlineNode>) -> BlockNode {
        BlockNode::Figure(FigureBlock {
            id: "f".into(),
            asset: "assets/a.png".into(),
            width: None,
            align: crate::FigureAlign::Center,
            caption,
        })
    }

    fn heading(level: u8, children: Vec<InlineNode>) -> BlockNode {
        BlockNode::Heading(HeadingBlock {
            id: "h".into(),
            level,
            children,
        })
    }

    fn table(col_span: u32, children: Vec<BlockNode>) -> BlockNode {
        BlockNode::Table(TableBlock {
            id: "t".into(),
            header_rows: 0,
            header_columns: 0,
            rows: vec![TableRow {
                id: "r".into(),
                cells: vec![TableCell {
                    id: "c".into(),
                    col_span,
                    row_span: 1,
                    children,
                }],
            }],
        })
    }

    #[test]
    fn normalizes_heading_and_figure_caption() {
        let body = written_body(vec![heading(2, unmerged()), figure(unmerged())]);
        let [BlockNode::Heading(heading), BlockNode::Figure(figure)] = body.as_slice() else {
            panic!("見出しと図のはず: {body:?}");
        };
        assert_eq!(heading.children, merged());
        assert_eq!(figure.caption, merged());
    }

    #[test]
    fn normalizes_title() {
        let body = written_body(vec![BlockNode::Title(TitleBlock {
            id: "t".into(),
            children: unmerged(),
        })]);
        let [BlockNode::Title(title)] = body.as_slice() else {
            panic!("表題のはず: {body:?}");
        };
        assert_eq!(title.children, merged());
    }

    #[test]
    fn normalizes_inside_table_cells() {
        let body = written_body(vec![table(1, vec![paragraph(unmerged())])]);
        let [BlockNode::Table(table)] = body.as_slice() else {
            panic!("表のはず: {body:?}");
        };
        let [BlockNode::Paragraph(p)] = table.rows[0].cells[0].children.as_slice() else {
            panic!("段落のはず: {table:?}");
        };
        assert_eq!(p.children, merged());
    }

    #[test]
    fn normalizes_inside_plugin_nodes() {
        let body = written_body(vec![plugin_block(vec![paragraph(vec![plugin_inline(
            unmerged(),
        )])])]);
        let [BlockNode::PluginBlock(block)] = body.as_slice() else {
            panic!("プラグインのブロックのはず: {body:?}");
        };
        let [BlockNode::Paragraph(p)] = block.children.as_slice() else {
            panic!("段落のはず: {block:?}");
        };
        assert_eq!(p.children, vec![plugin_inline(merged())]);
    }

    // すべての種類のコンテナを入れ子にした文書で、書き出し → 読み込み → 書き出しが変わらない
    #[test]
    fn writing_every_container_again_is_stable() {
        let inlines = || {
            vec![
                text("a", &[TextMark::Italic, TextMark::Bold]),
                text("", &[]),
                InlineNode::Link {
                    url: "https://example.com/".into(),
                    children: unmerged(),
                },
                InlineNode::Footnote {
                    content: unmerged(),
                },
                plugin_inline(unmerged()),
                text("b", &[TextMark::Bold, TextMark::Italic]),
            ]
        };
        let leaf = || paragraph(inlines());
        let list = |children: Vec<BlockNode>| ListBlock {
            id: "l".into(),
            items: vec![ListItem {
                id: "i".into(),
                children,
            }],
        };
        let quote = |children: Vec<BlockNode>| {
            BlockNode::Blockquote(BlockquoteBlock {
                id: "q".into(),
                children,
            })
        };
        let body = vec![
            heading(1, inlines()),
            leaf(),
            BlockNode::BulletList(list(vec![BlockNode::OrderedList(list(vec![leaf()]))])),
            quote(vec![table(1, vec![quote(vec![leaf()])])]),
            figure(inlines()),
            plugin_block(vec![leaf()]),
            BlockNode::CodeBlock(CodeBlockNode {
                id: "c".into(),
                language: Some(String::new()),
                src: "x".into(),
            }),
        ];
        let first = write_canonical(&doc_with(body), DocumentFormat::Package).unwrap();
        let second = write_canonical(&load(&first).unwrap(), DocumentFormat::Package).unwrap();
        assert_eq!(first, second);
        // 正規化が中まで届いている（空のテキスト・結合されないテキスト・空の language が残らない）
        assert!(!first.contains(r#""text": """#), "{first}");
        assert!(!first.contains(r#""text": "x""#), "{first}");
        assert!(!first.contains(r#""language""#), "{first}");
        assert!(!first.contains(r#""italic","#), "{first}");
    }

    // Rust で直接作った、読み込めない文書は書き出さない（05 §4.2）
    #[test]
    fn refuses_to_write_invalid_documents() {
        let broken_heading = |level| doc_with(vec![heading(level, vec![])]);
        // 既知の `type` で中身が壊れた値は、読み込むと Unknown にならずエラーになる（05 §2.1）。
        // 書き出しでは、読み直す前に「既知の type を入れた Unknown」として止まる
        let broken_unknown = doc_with(vec![BlockNode::Unknown(json!({
            "type": "heading", "id": "h", "level": 7, "children": []
        }))]);
        // 中身の正しい既知のノードを入れた Unknown は読み込めるが、読み直すと既知のノードになり、
        // 書き出すたびに形が変わる（正規化もキーの並べ替えもされない）
        let known_block = doc_with(vec![BlockNode::Unknown(json!({
            "type": "paragraph",
            "children": [{ "type": "text", "text": "a", "marks": ["code", "bold"] }],
            "id": "p"
        }))]);
        let known_inline = doc_with(vec![paragraph(vec![InlineNode::Unknown(json!({
            "type": "text", "text": "a"
        }))])]);
        let inline_as_block = doc_with(vec![BlockNode::Unknown(json!({
            "type": "text", "text": "a"
        }))]);
        let deprecated_block = doc_with(vec![BlockNode::Unknown(json!({
            "type": "mathBlock", "id": "m", "syntax": "typst", "src": "x"
        }))]);
        let deprecated_inline = doc_with(vec![paragraph(vec![InlineNode::Unknown(json!({
            "type": "mathInline", "syntax": "typst", "src": "x"
        }))])]);
        let display_math = || InlineNode::Math {
            id: "m".into(),
            display: true,
            syntax: crate::MathSyntax::Typst,
            src: "x".into(),
        };
        let display_in_heading = doc_with(vec![heading(1, vec![display_math()])]);
        let display_in_figure = doc_with(vec![figure(vec![display_math()])]);
        let display_in_footnote = doc_with(vec![paragraph(vec![InlineNode::Footnote {
            content: vec![display_math()],
        }])]);
        let display_in_link = doc_with(vec![paragraph(vec![InlineNode::Link {
            url: "https://example.com".into(),
            children: vec![display_math()],
        }])]);
        let display_in_plugin =
            doc_with(vec![paragraph(vec![plugin_inline(vec![display_math()])])]);
        let mut newer = broken_heading(1);
        newer.schema_version = crate::CURRENT_SCHEMA_VERSION + 1;
        // 置く場所の違う既知のノードや廃止されたノードは、読み直しで止まる（読み込めない文書）
        for (name, doc, prefix) in [
            ("level 0", broken_heading(0), UNREADABLE),
            ("level 7", broken_heading(7), UNREADABLE),
            ("colSpan 0", doc_with(vec![table(0, vec![])]), UNREADABLE),
            ("壊れた既知のノード", broken_unknown, UNSTABLE),
            ("既知のブロックを入れた Unknown", known_block, UNSTABLE),
            ("既知のインラインを入れた Unknown", known_inline, UNSTABLE),
            (
                "インラインをブロックの位置に置いた Unknown",
                inline_as_block,
                UNREADABLE,
            ),
            ("廃止された mathBlock", deprecated_block, UNREADABLE),
            ("廃止された mathInline", deprecated_inline, UNREADABLE),
            ("見出しの中の display: true", display_in_heading, UNREADABLE),
            ("図の中の display: true", display_in_figure, UNREADABLE),
            ("脚注の中の display: true", display_in_footnote, UNREADABLE),
            ("リンクの中の display: true", display_in_link, UNREADABLE),
            (
                "プラグインのインラインの中の display: true",
                display_in_plugin,
                UNREADABLE,
            ),
            ("新しいスキーマ版", newer, UNREADABLE),
        ] {
            for format in [DocumentFormat::Package, DocumentFormat::Folder] {
                let err = write_canonical(&doc, format).unwrap_err();
                let TepstError::InvalidDocument { message } = &err else {
                    panic!("{name}: {err:?}");
                };
                assert!(message.starts_with(prefix), "{name}: {message}");
            }
        }
        assert!(write_canonical(&broken_heading(6), DocumentFormat::Package).is_ok());
        // 未知の `type` の Unknown（中に既知のノードを持つものも）は、そのまま書き出せる
        let unknown = doc_with(vec![BlockNode::Unknown(json!({
            "type": "ext.sample.box", "id": "u",
            "children": [{ "type": "paragraph", "id": "p", "children": [] }]
        }))]);
        let first = write_canonical(&unknown, DocumentFormat::Package).unwrap();
        let second = write_canonical(&load(&first).unwrap(), DocumentFormat::Package).unwrap();
        assert_eq!(first, second);
    }

    // スキーマが型を決めない値（`attrs`・未知のノードの中）は JSON.stringify と一致しない（05 §4.2 の例外）。
    // 今の出力を固定する。入力は `small` から後ろが JSON.stringify の書く表記で、JSON.stringify の出力は
    // {"1":100000,"2":0,"b":1,"big":9007199254740992,"exp":10000000000000000,"small":0.000001,
    //  "neg":-0.0000015,"huge":123456789012345680000,"hugeNeg":-10000000000000000000,
    //  "float":1.4000000000000001}
    // `float` は JSON.stringify と一致する。17 桁の小数を読み直しても値が変わらないこと
    // （`serde_json` の `float_roundtrip`）を確かめる
    #[test]
    fn values_outside_the_schema_keep_the_serde_json_notation() {
        let values = concat!(
            r#"{ "b": 1.0, "2": -0.0, "1": 1E5, "big": 9007199254740993, "exp": 1e16, "#,
            r#""small": 0.000001, "neg": -0.0000015, "huge": 123456789012345680000, "#,
            r#""hugeNeg": -10000000000000000000, "float": 1.4000000000000001 }"#
        );
        let expected = concat!(
            r#"{"b":1.0,"2":-0.0,"1":100000.0,"big":9007199254740993,"exp":1e+16,"#,
            r#""small":1e-6,"neg":-1.5e-6,"huge":1.2345678901234568e+20,"hugeNeg":-1e+19,"#,
            r#""float":1.4000000000000001}"#
        );
        let values: serde_json::Value = serde_json::from_str(values).unwrap();
        let mut value: serde_json::Value = serde_json::from_str(FIXTURES[0].1).unwrap();
        value["body"] = json!([
            {
                "type": "pluginBlock", "id": "b", "plugin": "p", "node": "n",
                "attrs": { "v": values.clone() }
            },
            { "type": "ext.sample.box", "id": "u", "v": values }
        ]);
        let doc = load(&value.to_string()).unwrap();
        let out = write_canonical(&doc, DocumentFormat::Package).unwrap();
        let compact: serde_json::Value = serde_json::from_str(&out).unwrap();
        let compact = serde_json::to_string(&compact).unwrap();
        assert_eq!(compact.matches(expected).count(), 2, "{out}");
        // 書き出しを繰り返しても変わらない
        let again = write_canonical(&load(&out).unwrap(), DocumentFormat::Package).unwrap();
        assert_eq!(again, out);
    }

    /// 未知のノードとプラグインのブロックの `attrs` に `literal` を置いた、正規形の文書の文字列。
    ///
    /// `serde_json::Value` を通すと表記の違いが消えるので、数を文字列のまま差し込む（#156）。
    fn document_with_number(literal: &str) -> String {
        let mut value: serde_json::Value = serde_json::from_str(FIXTURES[0].1).unwrap();
        value["body"] = json!([
            {
                "type": "pluginBlock", "id": "b", "plugin": "p", "node": "n",
                "attrs": { "v": "@@NUMBER@@" }
            },
            { "type": "ext.sample.box", "id": "u", "v": "@@NUMBER@@" }
        ]);
        let text =
            write_canonical(&load(&value.to_string()).unwrap(), DocumentFormat::Package).unwrap();
        assert_eq!(text.matches("\"@@NUMBER@@\"").count(), 2, "{text}");
        text.replace("\"@@NUMBER@@\"", literal)
    }

    // JSON.stringify が書く表記の数は、正規形で書き直してもバイト列が変わらない（05 §4.2。#156）。
    // 入力は JSON.stringify の出力そのもので、Node で確かめた
    #[test]
    fn numbers_written_by_json_stringify_keep_their_bytes() {
        for literal in [
            "0",
            "1",
            "-1",
            "100",
            "1.1",
            "-2.5",
            "0.1",
            "1.4000000000000001",
            "123456789.123",
            "9007199254740991",
            "-9007199254740991",
            "1e-7",
            "-1.5e-10",
            "5e-324",
            "1e+21",
            "1.5e+300",
            "1.7976931348623157e+308",
        ] {
            let text = document_with_number(literal);
            let out = write_canonical(&load(&text).unwrap(), DocumentFormat::Package).unwrap();
            assert_eq!(out, text, "{literal}");
        }
    }

    // JSON.stringify と表記が違う数（05 §4.2 の例外）。正規形で書いた表記をバイト列で固定し、
    // その表記を書き直しても変わらないことを確かめる（#156）。値は double として変わらない
    // （`-0`・2^53 を超える整数・`1e-400` は、アプリの経路でも値が変わる。05 §4.2）
    #[test]
    fn numbers_outside_the_json_stringify_notation_have_a_fixed_notation() {
        for (input, expected) in [
            ("1.0", "1.0"),
            ("1E5", "100000.0"),
            ("1e2", "100.0"),
            ("1.10", "1.1"),
            ("-0", "-0.0"),
            ("-0.0", "-0.0"),
            ("0.000001", "1e-6"),
            ("1e16", "1e+16"),
            ("9007199254740993", "9007199254740993"),
            ("18446744073709551615", "18446744073709551615"),
            ("18446744073709551617", "1.8446744073709552e+19"),
            ("100000000000000000000", "1e+20"),
            ("-10000000000000000000", "-1e+19"),
            ("1e-400", "0.0"),
        ] {
            let out = write_canonical(
                &load(&document_with_number(input)).unwrap(),
                DocumentFormat::Package,
            )
            .unwrap();
            let expected = document_with_number(expected);
            assert_eq!(out, expected, "{input}");
            let again = write_canonical(&load(&out).unwrap(), DocumentFormat::Package).unwrap();
            assert_eq!(again, out, "{input}");
        }
    }

    // double の範囲を超える数は読まず、位置の分かる文言で止める（05 §4.2。#156）
    #[test]
    fn numbers_beyond_double_are_rejected_with_their_position() {
        for literal in ["1e400", "-1e400", "1e309"] {
            let text = document_with_number(literal);
            let err = load(&text).unwrap_err();
            let TepstError::InvalidDocument { message } = &err else {
                panic!("{literal}: {err:?}");
            };
            assert!(message.contains("数値が大きすぎて扱えません"), "{message}");
            // 列は数の末尾の文字（1 から数える）を指す
            let (line, column) = text
                .lines()
                .enumerate()
                .find_map(|(index, line)| {
                    line.find(literal)
                        .map(|start| (index + 1, line[..start].chars().count() + literal.len()))
                })
                .unwrap();
            assert!(
                message.starts_with(&format!("{line} 行 {column} 列で終わる数値")),
                "{message}"
            );
            let err = crate::open_document(
                &text,
                DocumentFormat::Package,
                &mut crate::block_id::testing::CountingSource::new(),
            )
            .unwrap_err();
            assert_eq!(
                err.to_string(),
                TepstError::InvalidDocument {
                    message: message.clone()
                }
                .to_string()
            );
        }
    }

    fn nested_lists(levels: usize) -> Document {
        let mut inner = paragraph(vec![text("x", &[])]);
        for _ in 0..levels {
            inner = BlockNode::BulletList(ListBlock {
                id: "l".into(),
                items: vec![ListItem {
                    id: "i".into(),
                    children: vec![inner],
                }],
            });
        }
        doc_with(vec![inner])
    }

    // 読めない深さの文書は書き出さない（読める上限はリスト 30 段。node.rs のテストと同じ）。
    // 31 段は書き出した後の `load` で、1000 段は書き出す前の粗い上限で止まる。文言は前半と原因の言い方が同じ
    #[test]
    fn refuses_to_write_documents_that_cannot_be_loaded() {
        std::thread::Builder::new()
            .stack_size(1 << 20)
            .spawn(|| {
                let ok = write_canonical(&nested_lists(30), DocumentFormat::Package).unwrap();
                assert!(load(&ok).is_ok());
                for levels in [31, 1000] {
                    let err = write_canonical(&nested_lists(levels), DocumentFormat::Package)
                        .unwrap_err();
                    let TepstError::InvalidDocument { message } = &err else {
                        panic!("{levels}: {err:?}");
                    };
                    assert!(message.starts_with(UNREADABLE), "{levels}: {message}");
                    assert!(
                        message.contains("ノードの入れ子が深すぎます"),
                        "{levels}: {message}"
                    );
                    // 書き出さなかった文字列の中の行と列は見せない
                    assert!(!message.contains("line"), "{levels}: {message}");
                }
                let err = write_canonical(&nested_lists(1000), DocumentFormat::Package);
                assert_eq!(err.unwrap_err(), too_deep());
            })
            .unwrap()
            .join()
            .unwrap();
    }

    #[test]
    fn document_format_uses_camel_case_on_the_boundary() {
        assert_eq!(json!(DocumentFormat::Package), json!("package"));
        assert_eq!(json!(DocumentFormat::Folder), json!("folder"));
        let folder: DocumentFormat = serde_json::from_value(json!("folder")).unwrap();
        assert_eq!(folder, DocumentFormat::Folder);
        assert!(serde_json::from_value::<DocumentFormat>(json!("Package")).is_err());
    }
}
