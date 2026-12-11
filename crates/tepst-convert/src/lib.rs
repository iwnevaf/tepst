// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#16)

//! Tepst AST から Typst ソースへの変換（`docs/03_rust_engine.md` §2）。
//!
//! 入出力を持たない純粋なロジックとして書く。Typst のエスケープとソースマップもここで扱う。
//! WASM 互換を保つ（`std::fs`・スレッド・ネットワーク・OS API を使わない）。
//!
//! 変換は 2 段で行う。文書のノードから中間 Typst AST を作り（`emit`）、それを文字列とソースマップに
//! 印字する（`ast::print`）。

#![forbid(unsafe_code)]

mod ast;
mod emit;
mod escape;
mod latex;
mod math;
mod math_document;
mod preamble;
mod raw_typst;
mod source_map;
mod warning;

use std::collections::{BTreeMap, BTreeSet};

use tepst_model::{Document, TepstError};

use crate::emit::{Context, Emit};
pub use crate::math::{MathError, MathErrorKind, TypstMath, convert_math};
pub use crate::math_document::{
    DISPLAY_BASELINE_MARKER, MathDocument, check_math_style, math_document,
};
pub use crate::preamble::{
    FontAvailability, MATH_FONT, NUMBERING_SYMBOLS, PAPER_NAMES, font_rules, referenced_fonts,
};
pub use crate::raw_typst::{RawTypstError, RawTypstErrorKind};
pub use crate::source_map::{SourceMap, SourceMapBlockKind, SourceMapEntry};
pub use crate::warning::{ConvertWarning, ConvertWarningKind};

/// `convert` のオプション（`docs/03_rust_engine.md` §2）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertOptions {
    /// ソースマップを作るか。偽なら `ConvertOutput::source_map` は空になる。
    pub emit_source_map: bool,
    /// 使えるプラグインの ID。ここにあるプラグインのノードは `#ext.<plugin-id>.<node>(..)` として出し、
    /// 無いプラグインのノードは「未対応ノード」の枠にする（06 §3.2）。
    ///
    /// ここに入れるのは、`ext.<plugin-id>` を定義する（プラグインの `lib.typ` を読み込む）呼び出し側の責任である。
    /// プラグインの仕組み（Phase 4）ができるまでは空にしておく。
    pub available_plugins: BTreeSet<String>,
    /// 文書が使うフォントのうち、和文フォントであるものと、無いもの（03 §2.9・§3.3）。
    ///
    /// フォントを持つ呼び出し側（`tepst-render`）が、[`referenced_fonts`] の名前について決める。
    pub fonts: FontAvailability,
    /// 図が読む仮想アセットの置き換え。元のパスは `ConvertOutput::assets` に残す。
    pub figure_asset_paths: BTreeMap<String, String>,
}

impl Default for ConvertOptions {
    /// ソースマップを作り、プラグインは使わない。
    fn default() -> Self {
        Self {
            emit_source_map: true,
            available_plugins: BTreeSet::new(),
            fonts: FontAvailability::default(),
            figure_asset_paths: BTreeMap::new(),
        }
    }
}

/// 文書が参照する画像などのアセットのパス（`docs/03_rust_engine.md` §2）。
///
/// `"assets/fig1.png"` のような `assets/` の下のパスが入る。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct AssetRef(pub String);

impl AssetRef {
    /// パスの文字列。
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// `convert` の出力（`docs/03_rust_engine.md` §2）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertOutput {
    /// 生成された `main.typ` のソース文字列。
    pub main_source: String,
    /// Typst ソースの UTF-8 バイト範囲とブロック ID の対応表。
    pub source_map: SourceMap,
    /// 参照している画像などのアセットのパス。文書の中で最初に現れた順に並び、重複は除かれる。
    pub assets: Vec<AssetRef>,
    /// 変換の警告。文書の中の順に並ぶ。
    pub warnings: Vec<ConvertWarning>,
}

/// 文書（Tepst AST）を Typst ソースに変換する。
///
/// 同じ入力に対して常に同じ `ConvertOutput` を返す。未知のノードと使えないプラグインのノードは
/// 「未対応ノード」の枠として出し、`warnings` に記録する。
///
/// # Errors
///
/// 既知のノードが不正なとき（埋め込めないプラグイン ID、空のリンク先、範囲外の見出しの階層、不正な形の表など）は
/// 黙って補わずに `TepstError::InvalidDocument` を返す（03 §2.1）。
pub fn convert(doc: &Document, options: &ConvertOptions) -> Result<ConvertOutput, TepstError> {
    convert_checked(doc, options, None)
}

/// 構文検査を通った式を追加検査し、失敗した式を枠と警告にする。
///
/// 文書全体のコンパイルが失敗した後の実行時エラーの分離に使う（03 §2.1）。
/// 検査は文書内の順に行い、構文が誤った式には呼ばない。
///
/// # Errors
///
/// 文書が不正なときは [`convert`] と同じエラーを返す。
pub fn convert_with_math_check<'a>(
    doc: &Document,
    options: &'a ConvertOptions,
    check: &'a mut MathCheck<'a>,
) -> Result<ConvertOutput, TepstError> {
    convert_checked(doc, options, Some(check))
}

/// 追加の式検査。真偽値はディスプレイの式かどうか。範囲は元の `src` 内のバイト位置。
pub type MathCheck<'a> = dyn FnMut(&TypstMath, bool) -> Result<(), MathError> + 'a;

fn convert_checked<'a>(
    doc: &Document,
    options: &'a ConvertOptions,
    check: Option<&'a mut MathCheck<'a>>,
) -> Result<ConvertOutput, TepstError> {
    let mut warnings = Vec::new();
    let preamble = preamble::preamble(&doc.settings, &options.fonts, &mut warnings)?;
    let mut cx = Context::new(options, &doc.settings, check);
    let mut markup = Vec::new();
    doc.body.emit(&mut cx, &mut markup)?;
    let (mut main_source, source_map) = ast::print(preamble, &markup, options.emit_source_map);
    if !markup.is_empty() {
        main_source.push('\n');
    }
    let (assets, body_warnings) = cx.finish();
    warnings.extend(body_warnings);
    Ok(ConvertOutput {
        main_source,
        source_map,
        assets,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tepst_model::{
        BlockNode, BlockquoteBlock, DocumentMeta, FigureAlign, FigureBlock, HeadingBlock,
        InlineNode, ListBlock, ListItem, MathSyntax, ParagraphAlign, ParagraphBlock,
        PluginBlockNode, PluginInlineNode, TableBlock, TableCell, TableRow, TextMark, TitleBlock,
    };

    use super::*;

    fn text(text: &str, marks: &[TextMark]) -> InlineNode {
        InlineNode::Text {
            text: text.to_owned(),
            marks: marks.to_vec(),
        }
    }

    fn paragraph_of(id: &str, children: Vec<InlineNode>) -> BlockNode {
        BlockNode::Paragraph(ParagraphBlock {
            id: id.into(),
            align: None,
            children,
        })
    }

    fn paragraph(id: &str, texts: &[&str]) -> BlockNode {
        paragraph_of(id, texts.iter().map(|t| text(t, &[])).collect())
    }

    fn document(body: Vec<BlockNode>) -> Document {
        Document::new(
            DocumentMeta::new("2026-10-30T02:00:00Z", "tepst/1.0.0"),
            body,
        )
    }

    fn convert_default(doc: &Document) -> ConvertOutput {
        convert(doc, &ConvertOptions::default()).unwrap()
    }

    /// 段落 1 つの中身の出力（末尾の改行を除く）。
    fn inline_source(children: Vec<InlineNode>) -> String {
        let out = convert_default(&document(vec![paragraph_of("p", children)]));
        body(&out.main_source).trim_end_matches('\n').to_owned()
    }

    /// 出力のうち、プリアンブル（文書設定。§2.9）の後の本文の部分。
    fn body(source: &str) -> &str {
        &source[body_start(source)..]
    }

    /// 本文の始まるバイト位置。プリアンブルは見出しの `#set` の行で終わる。
    fn body_start(source: &str) -> usize {
        let heading = source.find("\n#set heading(numbering: ").unwrap() + 1;
        heading + source[heading..].find('\n').unwrap() + 1
    }

    fn mapped_sources(out: &ConvertOutput) -> Vec<(&str, &str)> {
        out.source_map
            .entries()
            .iter()
            .map(|entry| {
                (
                    entry.node_id.as_str(),
                    &out.main_source[entry.byte_range.clone()],
                )
            })
            .collect()
    }

    /// 出力が Typst の構文として正しいことを確かめる。
    fn assert_no_syntax_errors(source: &str) {
        let root = typst_syntax::parse(source);
        let (errors, _) = root.errors_and_warnings();
        assert!(errors.is_empty(), "{errors:?}\n{source}");
    }

    fn math_inline(src: &str) -> InlineNode {
        math_with_id("math-inline", false, src)
    }

    fn math_with_id(id: &str, display: bool, src: &str) -> InlineNode {
        InlineNode::Math {
            id: id.into(),
            display,
            syntax: MathSyntax::Typst,
            src: src.to_owned(),
        }
    }

    fn math_block(id: &str, src: &str) -> BlockNode {
        paragraph_of(
            id,
            vec![InlineNode::Math {
                id: format!("{id}-math"),
                display: true,
                syntax: MathSyntax::Typst,
                src: src.to_owned(),
            }],
        )
    }

    fn load_fixture(json: &str) -> Document {
        tepst_model::load(json).unwrap()
    }

    #[test]
    fn converts_empty_document() {
        let out = convert_default(&document(vec![]));
        assert_eq!(body(&out.main_source), "");
        assert_eq!(out.source_map.entries(), []);
        assert_eq!(out.warnings, []);
    }

    #[test]
    fn preserves_empty_paragraphs_with_non_breaking_space() {
        let doc = document(vec![
            paragraph("p1", &["first"]),
            paragraph("p2", &[""]),
            paragraph("p3", &[]),
            paragraph("p4", &["last"]),
        ]);
        let out = convert_default(&doc);
        assert_eq!(
            body(&out.main_source),
            "first\n\n\\u{a0}\n\n\\u{a0}\n\nlast\n"
        );
        assert_eq!(
            mapped_sources(&out),
            [
                ("p1", "first"),
                ("p2", r"\u{a0}"),
                ("p3", r"\u{a0}"),
                ("p4", "last")
            ]
        );
    }

    #[test]
    fn snapshot_text_nodes_fixture() {
        let doc = load_fixture(include_str!(
            "../../tepst-model/tests/fixtures/v1/text-nodes.json"
        ));
        let out = convert_default(&doc);
        insta::assert_snapshot!("text_nodes_fixture", out.main_source);
        // 2 回変換しても同じ出力になること（決定性、08 §2.1）
        assert_eq!(out, convert_default(&doc));

        // 入れ子のブロックも含め、id を持つブロックはすべてソースマップに載る
        let ids: Vec<_> = out
            .source_map
            .entries()
            .iter()
            .map(|entry| entry.node_id.as_str())
            .collect();
        let expected: Vec<String> = (0x6f..=0x80)
            .map(|n| format!("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b{n:02x}"))
            .collect();
        assert_eq!(ids, expected);

        // プラグインは入っていないので、2 つとも枠になる
        assert_eq!(
            out.warnings,
            [
                ConvertWarning {
                    kind: ConvertWarningKind::PluginUnavailable {
                        plugin: "chem".into(),
                        node: "formula".into()
                    },
                    block_id: Some("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b71".into()),
                },
                ConvertWarning {
                    kind: ConvertWarningKind::PluginUnavailable {
                        plugin: "theorem-box".into(),
                        node: "theorem".into()
                    },
                    block_id: Some("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7f".into()),
                },
            ]
        );
    }

    #[test]
    fn snapshot_text_nodes_fixture_with_plugins() {
        let doc = load_fixture(include_str!(
            "../../tepst-model/tests/fixtures/v1/text-nodes.json"
        ));
        let options = ConvertOptions {
            available_plugins: ["chem".to_owned(), "theorem-box".to_owned()].into(),
            ..ConvertOptions::default()
        };
        let out = convert(&doc, &options).unwrap();
        assert_eq!(out.warnings, []);
        assert!(body(&out.main_source).contains(r#"#ext.chem.formula(zeta: "H2O", alpha: 1)"#));
        assert!(out.main_source.contains(
            "#ext.theorem-box.theorem(zeta: \"z\", alpha: (\"nested\": (1, none)))[定理]"
        ));
    }

    #[test]
    fn snapshot_math_figure_table_fixture() {
        let doc = load_fixture(include_str!(
            "../../tepst-model/tests/fixtures/v1/math-figure-table.json"
        ));
        let out = convert_default(&doc);
        insta::assert_snapshot!("math_figure_table_fixture", out.main_source);
        // 2 回変換しても同じ出力になること（決定性、08 §2.1）
        assert_eq!(out, convert_default(&doc));

        assert_eq!(
            out.assets,
            [
                AssetRef("assets/fig1.png".into()),
                AssetRef("assets/fig2.svg".into())
            ]
        );

        // `typst`・`latex`・`latex-gui` の式がすべて変換され、警告は無い（#110）
        assert_eq!(out.warnings, []);
        assert_no_syntax_errors(&out.main_source);

        // 表の行は Typst の table に構文要素が無いので、行を除くすべての id がソースマップに載る
        let ids: Vec<_> = out
            .source_map
            .entries()
            .iter()
            .map(|entry| entry.node_id.as_str())
            .collect();
        let expected: Vec<String> = (0x90..=0xa0)
            .filter(|n| !matches!(n, 0x96 | 0x9a | 0x9f))
            .map(|n| format!("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b{n:02x}"))
            .collect();
        assert_eq!(ids, expected);
    }

    #[test]
    fn snapshot_unknown_nodes_fixture() {
        let doc = load_fixture(include_str!(
            "../../tepst-model/tests/fixtures/v1/unknown-nodes.json"
        ));
        let out = convert_default(&doc);
        insta::assert_snapshot!("unknown_nodes_fixture", out.main_source);
        assert_eq!(
            out.warnings,
            [
                ConvertWarning {
                    kind: ConvertWarningKind::UnknownNode {
                        node_type: "ext.sample.chip".into()
                    },
                    block_id: Some("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d".into()),
                },
                ConvertWarning {
                    kind: ConvertWarningKind::UnknownNode {
                        node_type: "ext.sample.box".into()
                    },
                    block_id: Some("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7e".into()),
                },
            ]
        );
        assert_eq!(out.source_map.entries().len(), 2);
        assert_eq!(
            out.warnings[0].to_string(),
            "未対応のノードです: ext.sample.chip"
        );
    }

    #[test]
    fn unknown_block_without_id_is_framed_without_source_map() {
        let doc = document(vec![
            BlockNode::Unknown(json!({ "type": "future" })),
            paragraph("p", &["a"]),
        ]);
        let out = convert_default(&doc);
        assert_eq!(
            body(&out.main_source),
            "#block(stroke: 0.5pt + gray, inset: 0.5em, width: 100%)[#raw(\"future\")]\n\na\n"
        );
        assert_eq!(mapped_sources(&out), [("p", "a")]);
        assert_eq!(out.warnings[0].block_id, None);
    }

    #[test]
    fn nests_marks_in_canonical_order_with_code_innermost() {
        use TextMark::{Bold, Code, Italic, Strike, Underline};
        assert_eq!(
            inline_source(vec![text("x", &[Code, Strike, Underline, Italic, Bold])]),
            r#"#strong[#emph[#underline[#strike[#raw("x")]]]]"#
        );
        assert_eq!(
            inline_source(vec![text("a", &[Italic, Bold, Bold])]),
            "#strong[#emph[a]]"
        );
        assert_eq!(
            inline_source(vec![text(r#"a"\b"#, &[Code])]),
            r#"#raw("a\"\\b")"#
        );
        // 和文の語の途中でも効く
        assert_eq!(
            inline_source(vec![
                text("日本", &[]),
                text("太字", &[Bold]),
                text("語", &[])
            ]),
            "日本#strong[太字]語"
        );
    }

    #[test]
    fn merges_adjacent_texts_with_the_same_marks() {
        use TextMark::{Bold, Italic};
        assert_eq!(
            inline_source(vec![
                text("a ", &[Bold, Italic]),
                text("", &[]),
                text("b", &[Italic, Bold]),
                text("1", &[]),
                text(". c", &[]),
            ]),
            r"#strong[#emph[a b]]1\. c"
        );
    }

    #[test]
    fn escapes_text_that_would_continue_embedded_code() {
        use TextMark::Bold;
        assert_eq!(
            inline_source(vec![text("a", &[Bold]), text("(b).c", &[])]),
            r"#strong[a]\(b).c"
        );
        assert_eq!(
            inline_source(vec![text("a", &[Bold]), text(".field", &[])]),
            r"#strong[a]\.field"
        );
        assert_eq!(
            inline_source(vec![text("a", &[Bold]), text(";", &[])]),
            r"#strong[a]\;"
        );
        assert_eq!(
            inline_source(vec![InlineNode::HardBreak, text("[x]", &[])]),
            r"#linebreak()\[x\]"
        );
    }

    #[test]
    fn converts_links_footnotes_and_hard_breaks() {
        assert_eq!(
            inline_source(vec![
                InlineNode::Link {
                    url: "https://typst.app/?q=\"#\"".into(),
                    children: vec![text("Typst", &[TextMark::Bold])],
                },
                InlineNode::Link {
                    url: "mailto:a@example.com".into(),
                    children: vec![],
                },
                InlineNode::HardBreak,
                InlineNode::Footnote {
                    content: vec![text("注", &[])],
                },
            ]),
            r##"#link("https://typst.app/?q=\"#\"")[#strong[Typst]]#link("mailto:a@example.com")#linebreak()#footnote[注]"##
        );
    }

    #[test]
    fn appends_word_joiner_to_links_ending_with_soft_hyphen() {
        let link = |url: &str, children| InlineNode::Link {
            url: url.into(),
            children,
        };
        // 最後のテキストが（空白を除いて）ソフトハイフンで終わるときだけ足す
        assert_eq!(
            inline_source(vec![link("x", vec![text("a\u{ad}", &[])])]),
            "#link(\"x\")[a\u{ad}\u{2060}]"
        );
        assert_eq!(
            inline_source(vec![link(
                "x",
                vec![text("a\u{ad}", &[TextMark::Bold]), text(" ", &[])]
            )]),
            "#link(\"x\")[#strong[a\u{ad}]\\u{20}\u{2060}]"
        );
        assert_eq!(
            inline_source(vec![link("x", vec![text("a\u{ad}", &[TextMark::Code])])]),
            "#link(\"x\")[#raw(\"a\u{ad}\")\u{2060}]"
        );
        // 中身が無ければ URL を中身として書き出す
        assert_eq!(
            inline_source(vec![link("a\u{ad}", vec![])]),
            "#link(\"a\u{ad}\")[a\u{ad}\u{2060}]"
        );
        // Typst の表示と同じく `mailto:`・`tel:` を除く
        assert_eq!(
            inline_source(vec![link("mailto:a\u{ad}", vec![])]),
            "#link(\"mailto:a\u{ad}\")[a\u{ad}\u{2060}]"
        );
        for unchanged in [
            link("x", vec![text("a\u{ad}b", &[])]),
            link("x", vec![text("a\u{ad}", &[]), InlineNode::HardBreak]),
            link("a\u{ad}b", vec![]),
        ] {
            assert!(
                !inline_source(vec![unchanged.clone()]).contains('\u{2060}'),
                "{unchanged:?}"
            );
        }
    }

    #[test]
    fn rejects_empty_link_url() {
        let doc = document(vec![paragraph_of(
            "p",
            vec![InlineNode::Link {
                url: String::new(),
                children: vec![],
            }],
        )]);
        // 扱いは #166 で決定待ち。今はエラーにし、含むブロックの id を付ける
        let Err(TepstError::InvalidDocument { message }) =
            convert(&doc, &ConvertOptions::default())
        else {
            panic!("空のリンク先はエラーになるはず");
        };
        assert_eq!(message, "リンクの url が空です（ブロック p）");
    }

    #[test]
    fn rejects_heading_level_out_of_range() {
        for level in [0, 7] {
            let doc = document(vec![BlockNode::Heading(HeadingBlock {
                id: "h".into(),
                level,
                children: vec![],
            })]);
            assert!(
                convert(&doc, &ConvertOptions::default()).is_err(),
                "{level}"
            );
        }
    }

    #[test]
    fn aligns_paragraphs_with_scoped_set_rules() {
        let aligned = |align| {
            let doc = document(vec![BlockNode::Paragraph(ParagraphBlock {
                id: "p".into(),
                align: Some(align),
                children: vec![text("a", &[])],
            })]);
            body(&convert_default(&doc).main_source).to_owned()
        };
        assert_eq!(
            aligned(ParagraphAlign::Center),
            "#[#set par(justify: false)\n#set align(center)\na]\n"
        );
        assert_eq!(
            aligned(ParagraphAlign::Justify),
            "#[#set par(justify: true)\na]\n"
        );
    }

    fn page_break(id: &str) -> BlockNode {
        BlockNode::PageBreak { id: id.into() }
    }

    #[test]
    fn drops_page_breaks_in_containers_with_warnings() {
        let doc = document(vec![
            page_break("top"),
            BlockNode::BulletList(ListBlock {
                id: "l".into(),
                items: vec![ListItem {
                    id: "i".into(),
                    children: vec![
                        paragraph("p1", &["a"]),
                        page_break("in-list"),
                        paragraph("p2", &["b"]),
                    ],
                }],
            }),
            BlockNode::Blockquote(tepst_model::BlockquoteBlock {
                id: "q".into(),
                children: vec![page_break("in-quote")],
            }),
            BlockNode::PluginBlock(PluginBlockNode {
                id: "x".into(),
                plugin: "box".into(),
                node: "frame".into(),
                attrs: serde_json::Map::new(),
                children: vec![page_break("in-plugin")],
            }),
            BlockNode::Table(TableBlock {
                id: "t".into(),
                header_rows: 0,
                header_columns: 0,
                rows: vec![TableRow {
                    id: "r".into(),
                    cells: vec![TableCell {
                        id: "c".into(),
                        col_span: 1,
                        row_span: 1,
                        children: vec![page_break("in-table"), paragraph("p3", &["c"])],
                    }],
                }],
            }),
        ]);
        let options = ConvertOptions {
            available_plugins: ["box".to_owned()].into(),
            ..ConvertOptions::default()
        };
        let out = convert(&doc, &options).unwrap();
        assert_eq!(
            body(&out.main_source),
            "#pagebreak()\n\n#list[a\n\nb]\n\n#quote(block: true)[]\n\n#ext.box.frame()\n\n#align(center, block(align(start, table(columns: 1, [c]))))\n"
        );
        let warned: Vec<_> = out
            .warnings
            .iter()
            .map(|warning| (warning.kind.clone(), warning.block_id.as_deref()))
            .collect();
        assert_eq!(
            warned,
            [
                (ConvertWarningKind::PageBreakInContainer, Some("in-list")),
                (ConvertWarningKind::PageBreakInContainer, Some("in-quote")),
                (ConvertWarningKind::PageBreakInContainer, Some("in-plugin")),
                (ConvertWarningKind::PageBreakInContainer, Some("in-table")),
            ]
        );
    }

    #[test]
    fn converts_figures_and_collects_deduped_assets() {
        let doc = document(vec![
            BlockNode::Figure(FigureBlock {
                id: "f1".into(),
                asset: "assets/diagram.png".into(),
                width: Some("120pt".into()),
                align: FigureAlign::Left,
                caption: vec![text("左の", &[]), text("図", &[TextMark::Bold])],
            }),
            BlockNode::Figure(FigureBlock {
                id: "f2".into(),
                asset: "assets/diagram.png".into(),
                width: None,
                align: FigureAlign::Center,
                caption: vec![],
            }),
        ]);
        let out = convert_default(&doc);
        assert_eq!(
            body(&out.main_source),
            concat!(
                "#[#show figure: set align(left)\n",
                "#figure(image(\"assets/diagram.png\", width: 120pt), caption: [左の#strong[図]])]\n\n",
                "#figure(image(\"assets/diagram.png\"), numbering: none)\n"
            )
        );
        assert_eq!(out.assets, [AssetRef("assets/diagram.png".into())]);
        assert_eq!(out.assets[0].as_str(), "assets/diagram.png");
        assert_eq!(out.warnings, []);
        assert_eq!(
            mapped_sources(&out),
            [
                (
                    "f1",
                    "#[#show figure: set align(left)\n#figure(image(\"assets/diagram.png\", width: 120pt), caption: [左の#strong[図]])]"
                ),
                (
                    "f2",
                    "#figure(image(\"assets/diagram.png\"), numbering: none)"
                ),
            ]
        );
    }

    // 中身の無いキャプション（空・空のテキスト・強制改行だけ）は `caption` を出さず、番号を進めない（#505）。
    // 空白だけのテキストは中身として扱う（エディタの `hasNoContent` と同じ判定）
    #[test]
    fn figure_without_caption_content_has_no_numbering() {
        let figure = |caption: Vec<InlineNode>| {
            let doc = document(vec![BlockNode::Figure(FigureBlock {
                id: "f".into(),
                asset: "assets/fig.png".into(),
                width: None,
                align: FigureAlign::Right,
                caption,
            })]);
            let out = convert_default(&doc);
            assert_eq!(out.warnings, []);
            body(&out.main_source).to_owned()
        };
        let shown = |figure: &str| format!("#[#show figure: set align(right)\n{figure}]\n");
        let none = shown("#figure(image(\"assets/fig.png\"), numbering: none)");
        for caption in [
            vec![],
            vec![text("", &[])],
            vec![text("", &[TextMark::Bold])],
            vec![InlineNode::HardBreak],
            vec![InlineNode::HardBreak, text("", &[]), InlineNode::HardBreak],
        ] {
            assert_eq!(figure(caption.clone()), none, "{caption:?}");
        }
        assert_eq!(
            figure(vec![text(" ", &[])]),
            shown(r#"#figure(image("assets/fig.png"), caption: [\u{20}])"#)
        );
        assert_eq!(
            figure(vec![InlineNode::HardBreak, text("図", &[])]),
            shown("#figure(image(\"assets/fig.png\"), caption: [#linebreak()図])")
        );
    }

    #[test]
    fn omits_invalid_figure_width_with_warning() {
        for bad in ["60%) #panic()", "0%", "-10pt", "100px", ""] {
            let doc = document(vec![BlockNode::Figure(FigureBlock {
                id: "f".into(),
                asset: "assets/fig.png".into(),
                width: Some(bad.into()),
                align: FigureAlign::Center,
                caption: vec![text("図", &[])],
            })]);
            let out = convert_default(&doc);
            assert_eq!(
                body(&out.main_source),
                "#figure(image(\"assets/fig.png\"), caption: [図])\n",
                "{bad}"
            );
            assert_eq!(out.assets, [AssetRef("assets/fig.png".into())]);
            assert_eq!(
                out.warnings,
                [ConvertWarning {
                    kind: ConvertWarningKind::InvalidFigureWidth { width: bad.into() },
                    block_id: Some("f".into()),
                }],
                "{bad}"
            );
            assert_eq!(
                out.warnings[0].to_string(),
                format!("図の幅 {bad:?} が正しくないため、元の大きさで表示します")
            );
        }
    }

    #[test]
    fn frames_figure_with_invalid_asset_path_without_collecting_asset() {
        for bad in [
            "",
            "fig.png",
            "assets/",
            "assets/.",
            "assets/..",
            "assets/../secret.png",
            "assets/sub/fig.png",
            r"assets\fig.png",
            "assets/fig\n.png",
        ] {
            let doc = document(vec![BlockNode::Figure(FigureBlock {
                id: "f".into(),
                asset: bad.into(),
                width: Some("60%) #panic()".into()),
                align: FigureAlign::Center,
                caption: vec![text("説明", &[])],
            })]);
            let out = convert_default(&doc);
            assert_eq!(
                body(&out.main_source),
                "#block(stroke: 0.5pt + gray, inset: 0.5em, width: 100%)[#raw(\"figure\")\n\n説明]\n",
                "{bad}"
            );
            assert_eq!(out.assets, [], "{bad}");
            assert_eq!(
                out.warnings,
                [ConvertWarning {
                    kind: ConvertWarningKind::InvalidFigureAsset { asset: bad.into() },
                    block_id: Some("f".into()),
                }],
                "{bad}"
            );
            assert_eq!(
                out.warnings[0].to_string(),
                format!("図のパス {bad:?} が正しくないため、図を表示できません")
            );
        }

        // 中身の無いキャプション（強制改行だけ）は枠に入れず、空の枠になる（03 §2.6。#505）
        let doc = document(vec![BlockNode::Figure(FigureBlock {
            id: "f".into(),
            asset: "assets/sub/fig.png".into(),
            width: None,
            align: FigureAlign::Center,
            caption: vec![InlineNode::HardBreak, text("", &[])],
        })]);
        let out = convert_default(&doc);
        assert_eq!(
            body(&out.main_source),
            "#block(stroke: 0.5pt + gray, inset: 0.5em, width: 100%)[#raw(\"figure\")]\n"
        );
        assert_eq!(out.warnings.len(), 1);
    }

    #[test]
    fn converts_table_with_multi_block_cells_and_headers() {
        let doc = document(vec![BlockNode::Table(TableBlock {
            id: "t".into(),
            header_rows: 1,
            header_columns: 1,
            rows: vec![
                TableRow {
                    id: "r1".into(),
                    cells: vec![
                        TableCell {
                            id: "c11".into(),
                            col_span: 1,
                            row_span: 1,
                            children: vec![paragraph("p11", &["左上"])],
                        },
                        TableCell {
                            id: "c12".into(),
                            col_span: 1,
                            row_span: 1,
                            children: vec![paragraph("p12", &["右上"])],
                        },
                    ],
                },
                TableRow {
                    id: "r2".into(),
                    cells: vec![
                        TableCell {
                            id: "c21".into(),
                            col_span: 1,
                            row_span: 1,
                            children: vec![paragraph("p21", &["見出し列"])],
                        },
                        TableCell {
                            id: "c22".into(),
                            col_span: 1,
                            row_span: 1,
                            children: vec![
                                paragraph("p22a", &["1 段目"]),
                                paragraph("p22b", &["2 段目"]),
                            ],
                        },
                    ],
                },
            ],
        })]);
        let out = convert_default(&doc);
        assert_eq!(
            body(&out.main_source),
            concat!(
                "#align(center, block(align(start, table(columns: 2, ",
                "table.header([#set text(weight: \"bold\")\n左上], [#set text(weight: \"bold\")\n右上]), ",
                "[#set text(weight: \"bold\")\n見出し列], ",
                "[1 段目\n\n2 段目]))))\n"
            )
        );
        assert_eq!(
            mapped_sources(&out),
            [
                ("t", body(&out.main_source).trim_end_matches('\n')),
                ("c11", "#set text(weight: \"bold\")\n左上"),
                ("p11", "左上"),
                ("c12", "#set text(weight: \"bold\")\n右上"),
                ("p12", "右上"),
                ("c21", "#set text(weight: \"bold\")\n見出し列"),
                ("p21", "見出し列"),
                ("c22", "1 段目\n\n2 段目"),
                ("p22a", "1 段目"),
                ("p22b", "2 段目"),
            ]
        );
    }

    #[test]
    fn rejects_malformed_tables_constructed_in_rust() {
        let cell = |col_span, row_span| TableCell {
            id: "c".into(),
            col_span,
            row_span,
            children: vec![],
        };
        let row = |cells| TableRow {
            id: "r".into(),
            cells,
        };
        let cases = [
            // 行が無い
            TableBlock {
                id: "t".into(),
                header_rows: 0,
                header_columns: 0,
                rows: vec![],
            },
            // 列が 0
            TableBlock {
                id: "t".into(),
                header_rows: 0,
                header_columns: 0,
                rows: vec![row(vec![])],
            },
            // col_span が 0
            TableBlock {
                id: "t".into(),
                header_rows: 0,
                header_columns: 0,
                rows: vec![row(vec![cell(0, 1)])],
            },
            // row_span が行数からはみ出す
            TableBlock {
                id: "t".into(),
                header_rows: 0,
                header_columns: 0,
                rows: vec![row(vec![cell(1, 2)])],
            },
            // 行ごとの列数が揃わない
            TableBlock {
                id: "t".into(),
                header_rows: 0,
                header_columns: 0,
                rows: vec![row(vec![cell(2, 1)]), row(vec![cell(1, 1)])],
            },
            // header_rows が行数を超える
            TableBlock {
                id: "t".into(),
                header_rows: 2,
                header_columns: 0,
                rows: vec![row(vec![cell(1, 1)])],
            },
            // header_columns が列数を超える
            TableBlock {
                id: "t".into(),
                header_rows: 0,
                header_columns: 2,
                rows: vec![row(vec![cell(1, 1)])],
            },
            // header_rows と本文をまたぐ row_span
            TableBlock {
                id: "t".into(),
                header_rows: 1,
                header_columns: 0,
                rows: vec![row(vec![cell(1, 2), cell(1, 1)]), row(vec![cell(1, 1)])],
            },
        ];
        for table in cases {
            let doc = document(vec![BlockNode::Table(table)]);
            let Err(TepstError::InvalidDocument { message }) =
                convert(&doc, &ConvertOptions::default())
            else {
                panic!("不正な表はエラーになるはず");
            };
            assert!(message.ends_with("（ブロック t）"), "{message}");
        }
    }

    // 列の数の上限は暫定（#170）
    #[test]
    fn rejects_tables_with_too_many_columns() {
        let table = |col_span| {
            document(vec![BlockNode::Table(TableBlock {
                id: "t".into(),
                header_rows: 0,
                header_columns: 0,
                rows: vec![TableRow {
                    id: "r".into(),
                    cells: vec![TableCell {
                        id: "c".into(),
                        col_span,
                        row_span: 1,
                        children: vec![],
                    }],
                }],
            })])
        };
        assert!(convert(&table(1000), &ConvertOptions::default()).is_ok());
        for col_span in [1001, u32::MAX] {
            let Err(TepstError::InvalidDocument { message }) =
                convert(&table(col_span), &ConvertOptions::default())
            else {
                panic!("列の数が上限を超える表はエラーになるはず: {col_span}");
            };
            assert!(message.contains("上限は 1000 列"), "{message}");
        }
    }

    fn plugin_inline(plugin: &str, node: &str) -> InlineNode {
        InlineNode::PluginInline(PluginInlineNode {
            plugin: plugin.into(),
            node: node.into(),
            attrs: serde_json::Map::new(),
            children: vec![],
        })
    }

    const UNEMBEDDABLE_NAMES: [(&str, &str); 6] = [
        ("Chem", "formula"),
        ("chem", "formula(1)"),
        ("chem); #panic(", "x"),
        ("chem", "none"),
        ("", "x"),
        ("chem", "数式"),
    ];

    // 使えるプラグインのノードは、名前を埋め込む前に検査し、外れたらエラーにする（規則は暫定。#165）
    #[test]
    fn rejects_unembeddable_names_of_available_plugins() {
        for (plugin, node) in UNEMBEDDABLE_NAMES {
            let doc = document(vec![paragraph_of("p", vec![plugin_inline(plugin, node)])]);
            let options = ConvertOptions {
                available_plugins: [plugin.to_owned()].into(),
                ..ConvertOptions::default()
            };
            let Err(TepstError::InvalidDocument { message }) = convert(&doc, &options) else {
                panic!("{plugin} {node}");
            };
            // 直す場所がわかるように、含むブロックの id を付ける
            assert!(message.ends_with("（ブロック p）"), "{message}");
        }
    }

    // 使えないプラグインのノードは名前を埋め込まないので、名前が規則の外でも枠と警告にする
    #[test]
    fn frames_unavailable_plugins_even_with_unembeddable_names() {
        for (plugin, node) in UNEMBEDDABLE_NAMES {
            let doc = document(vec![
                paragraph_of("p", vec![plugin_inline(plugin, node)]),
                BlockNode::PluginBlock(PluginBlockNode {
                    id: "x".into(),
                    plugin: plugin.into(),
                    node: node.into(),
                    attrs: serde_json::Map::new(),
                    children: vec![],
                }),
            ]);
            let out = convert_default(&doc);
            let label = format!("ext.{plugin}.{node}");
            assert_eq!(out.warnings.len(), 2, "{plugin} {node}");
            assert_eq!(
                out.warnings[1],
                ConvertWarning {
                    kind: ConvertWarningKind::PluginUnavailable {
                        plugin: plugin.into(),
                        node: node.into()
                    },
                    block_id: Some("x".into()),
                }
            );
            // 名前は枠のラベルの文字列リテラルにだけ入る
            let mut literal = String::new();
            crate::escape::escape_string_into(&label, &mut literal);
            assert!(
                out.main_source.contains(&format!("#raw(\"{literal}\")")),
                "{}",
                body(&out.main_source)
            );
        }
    }

    #[test]
    fn passes_plugin_attrs_as_named_arguments() {
        let attrs = json!({
            "plain": "\"#]",
            "not an identifier": 1,
            "big": 18_446_744_073_709_551_615_u64,
            "float": 0.5,
            "list": [true, null, {}],
            "one": ["x"]
        });
        let node = InlineNode::PluginInline(PluginInlineNode {
            plugin: "chem".into(),
            node: "formula".into(),
            attrs: attrs.as_object().unwrap().clone(),
            children: vec![text("H", &[]), text("2", &[TextMark::Bold])],
        });
        let doc = document(vec![paragraph_of("p", vec![node])]);
        let options = ConvertOptions {
            available_plugins: ["chem".to_owned()].into(),
            ..ConvertOptions::default()
        };
        assert_eq!(
            body(&convert(&doc, &options).unwrap().main_source),
            concat!(
                r##"#ext.chem.formula(plain: "\"#]", ..("not an identifier": 1), big: 1.8446744073709552e19, "##,
                r#"float: 0.5, list: (true, none, (:)), one: ("x",))[H#strong[2]]"#,
                "\n"
            )
        );
    }

    #[test]
    fn frames_unavailable_plugin_inline_with_children() {
        let node = InlineNode::PluginInline(PluginInlineNode {
            plugin: "chem".into(),
            node: "formula".into(),
            attrs: serde_json::Map::new(),
            children: vec![text("H2O", &[])],
        });
        assert_eq!(
            inline_source(vec![text("a", &[]), node, text("b", &[])]),
            r#"a#box(stroke: 0.5pt + gray, inset: (x: 0.2em), outset: (y: 0.2em))[#raw("ext.chem.formula")\u{20}H2O]b"#
        );
    }

    #[test]
    fn keeps_raw_typst_and_ends_it_with_newline() {
        let doc = document(vec![
            BlockNode::RawTypst(tepst_model::RawTypstBlock {
                id: "r".into(),
                src: "#let x = 1 // comment".into(),
            }),
            paragraph("p", &["a"]),
        ]);
        let out = convert_default(&doc);
        assert_eq!(body(&out.main_source), "#let x = 1 // comment\n\n\na\n");
        assert_eq!(
            mapped_sources(&out),
            [("r", "#let x = 1 // comment\n"), ("p", "a")]
        );
        // RawTypst のブロックだけ、出力が `src` そのものであることを種類で示す（03 §2.2）
        let kinds: Vec<_> = out
            .source_map
            .entries()
            .iter()
            .map(|entry| entry.kind)
            .collect();
        assert_eq!(
            kinds,
            [SourceMapBlockKind::RawTypst, SourceMapBlockKind::Other]
        );
    }

    #[test]
    fn frames_raw_typst_left_open_and_keeps_following_blocks() {
        // 閉じないブロックコメントは後ろのブロックを黙って隠すので、`src` を出さずに枠と警告にする（#241。03 §2.5）
        let raw = |id: &str, src: &str| {
            BlockNode::RawTypst(tepst_model::RawTypstBlock {
                id: id.into(),
                src: src.into(),
            })
        };
        let doc = document(vec![
            raw("r", "😀/* open"),
            paragraph("p", &["after"]),
            BlockNode::Blockquote(BlockquoteBlock {
                id: "q".into(),
                children: vec![raw("qr", "$x")],
            }),
        ]);
        let out = convert_default(&doc);
        assert_eq!(
            body(&out.main_source),
            concat!(
                r#"#block(stroke: 0.5pt + red, inset: 0.5em, width: 100%)[#raw("😀/* open", block: true)]"#,
                "\n\nafter\n\n",
                r#"#quote(block: true)[#block(stroke: 0.5pt + red, inset: 0.5em, width: 100%)[#raw("$x", block: true)]]"#,
                "\n"
            )
        );
        assert_eq!(
            out.warnings,
            [
                ConvertWarning {
                    kind: ConvertWarningKind::InvalidRawTypst {
                        error: RawTypstError {
                            kind: RawTypstErrorKind::UnclosedComment,
                            range: 4..6,
                        },
                        src: "😀/* open".into(),
                    },
                    block_id: Some("r".into()),
                },
                ConvertWarning {
                    kind: ConvertWarningKind::InvalidRawTypst {
                        error: RawTypstError {
                            kind: RawTypstErrorKind::UnclosedEquation,
                            range: 0..1,
                        },
                        src: "$x".into(),
                    },
                    block_id: Some("qr".into()),
                },
            ]
        );
        // 枠の出力は `src` ではないので、RawTypst の種類で記録しない（03 §2.2）
        let kinds: Vec<_> = out
            .source_map
            .entries()
            .iter()
            .map(|entry| (entry.node_id.as_str(), entry.kind))
            .collect();
        assert_eq!(
            kinds,
            [
                ("r", SourceMapBlockKind::Other),
                ("p", SourceMapBlockKind::Other),
                ("q", SourceMapBlockKind::Other),
                ("qr", SourceMapBlockKind::Other),
            ]
        );
    }

    #[test]
    fn converts_inline_and_display_math_by_node_type() {
        // 前後の空白を除いて埋め込む。保存する `src` は変えない
        let doc = document(vec![
            paragraph_of(
                "p",
                vec![
                    text("x は ", &[]),
                    math_inline("  a^2 \n"),
                    text("(1).", &[]),
                ],
            ),
            math_block("m", "\n sum_(k=1)^n k \n"),
        ]);
        let out = convert_default(&doc);
        assert_eq!(
            body(&out.main_source),
            "x は\\u{20}$a^2$(1).\n\n$ sum_(k=1)^n k $\n"
        );
        assert_eq!(
            mapped_sources(&out),
            [("p", "x は\\u{20}$a^2$(1)."), ("m", "$ sum_(k=1)^n k $")]
        );
        assert_eq!(out.warnings, []);
        let BlockNode::Paragraph(p) = &doc.body[1] else {
            panic!()
        };
        let [InlineNode::Math { src, .. }] = p.children.as_slice() else {
            panic!()
        };
        assert_eq!(src, "\n sum_(k=1)^n k \n");
    }

    #[test]
    fn keeps_blank_display_math_as_display() {
        // 中身の無い別行数式（`display: true`）も、ディスプレイの式として組版させる（03 §2.7）。インラインの式は変えない
        let doc = document(vec![
            math_block("m1", ""),
            math_block("m2", " /* a */ "),
            paragraph_of("p", vec![math_inline(" "), text("x", &[])]),
        ]);
        let out = convert_default(&doc);
        assert_eq!(
            mapped_sources(&out),
            [("m1", "$ \"\" $"), ("m2", "$ \"\" $"), ("p", "$$x")]
        );
        assert_eq!(out.warnings, []);
    }

    #[test]
    fn frames_invalid_math_with_warnings_instead_of_failing() {
        let doc = document(vec![
            paragraph_of(
                "p",
                vec![
                    math_inline("x"),
                    text(" と ", &[]),
                    math_with_id("bad1", false, "a$ b $c"),
                    InlineNode::Footnote {
                        content: vec![math_with_id("bad2", false, r#"#panic("x")"#)],
                    },
                ],
            ),
            math_block("m1", "x // $"),
            math_block("m2", "y"),
        ]);
        let out = convert_default(&doc);
        insta::assert_snapshot!("invalid_math", out.main_source);
        assert_no_syntax_errors(&out.main_source);

        let warnings: Vec<_> = out
            .warnings
            .iter()
            .map(|warning| match &warning.kind {
                ConvertWarningKind::InvalidMath {
                    error,
                    math_id,
                    src,
                } => {
                    // 範囲は警告の持つ `src` の中を指す（`tepst-render` が UTF-16 に直す。03 §2.2）
                    if let Some(range) = &error.range {
                        assert!(src.get(range.clone()).is_some(), "{src:?}: {range:?}");
                    }
                    (
                        warning.block_id.as_deref(),
                        math_id.as_str(),
                        error.kind.clone(),
                        error.range.clone(),
                    )
                }
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(
            warnings,
            [
                (
                    Some("p"),
                    "bad1",
                    MathErrorKind::NotSingleEquation,
                    Some(1..2)
                ),
                // 脚注の中の式も、脚注を含む段落を指す
                (Some("p"), "bad2", MathErrorKind::CodeNotAllowed, Some(0..1)),
                (
                    // 別行数式は、それを含む段落を指す
                    Some("m1"),
                    "m1-math",
                    MathErrorKind::Syntax {
                        message: "unclosed delimiter".into()
                    },
                    // 誤りが本体の外（開きの `$`）を指すので、本体の末尾を指す
                    Some(6..6)
                ),
            ]
        );
        assert_eq!(
            out.warnings[1].to_string().split('。').next(),
            Some("数式の中では # と std を使えません")
        );
        // 枠もソースマップに載る
        assert_eq!(
            mapped_sources(&out)
                .iter()
                .map(|(id, _)| *id)
                .collect::<Vec<_>>(),
            ["p", "m1", "m2"]
        );
    }

    // 表題は必ず中身を渡して出し、インラインが中に入り、ソースマップが効く（#482）
    #[test]
    fn writes_title_with_explicit_body() {
        let title = |id: &str, children| {
            BlockNode::Title(TitleBlock {
                id: id.into(),
                children,
            })
        };
        let doc = document(vec![
            title(
                "t1",
                vec![
                    text("a]", &[TextMark::Bold]),
                    math_inline("x"),
                    InlineNode::HardBreak,
                    text("b", &[]),
                ],
            ),
            title("t2", vec![]),
            BlockNode::Blockquote(BlockquoteBlock {
                id: "q".into(),
                children: vec![title("t3", vec![text("c", &[])])],
            }),
        ]);
        let out = convert_default(&doc);
        assert_eq!(out.warnings, []);
        assert_no_syntax_errors(&out.main_source);
        let sources = mapped_sources(&out);
        for (id, source) in [
            ("t1", r"#title[#strong[a\]]$x$#linebreak()b]"),
            ("t2", "#title[]"),
            ("t3", "#title[c]"),
        ] {
            assert!(sources.contains(&(id, source)), "{sources:?}");
        }
    }

    // 表題の中の式の誤りは、表題のブロックを指す
    #[test]
    fn locates_invalid_math_in_title() {
        let doc = document(vec![BlockNode::Title(TitleBlock {
            id: "t".into(),
            children: vec![math_with_id("m", false, "a$ b $c")],
        })]);
        let out = convert_default(&doc);
        assert_eq!(out.warnings.len(), 1);
        assert_eq!(out.warnings[0].block_id.as_deref(), Some("t"));
    }

    #[test]
    fn embeds_math_inside_containers_without_breaking_syntax() {
        // `]` や `[` を含む式も、中身の引数（`[..]`）を閉じない
        let cell = |id: &str, children: Vec<BlockNode>| TableCell {
            id: id.into(),
            col_span: 1,
            row_span: 1,
            children,
        };
        let doc = document(vec![
            BlockNode::Heading(HeadingBlock {
                id: "h".into(),
                level: 1,
                children: vec![math_inline("]"), text("a", &[TextMark::Bold])],
            }),
            BlockNode::BulletList(ListBlock {
                id: "l".into(),
                items: vec![ListItem {
                    id: "i".into(),
                    children: vec![math_block("m", "[ x")],
                }],
            }),
            BlockNode::Table(TableBlock {
                id: "t".into(),
                header_rows: 0,
                header_columns: 0,
                rows: vec![TableRow {
                    id: "r".into(),
                    cells: vec![cell(
                        "c",
                        vec![paragraph_of(
                            "cp",
                            vec![InlineNode::Link {
                                url: "https://example.com".into(),
                                children: vec![math_inline("x]")],
                            }],
                        )],
                    )],
                }],
            }),
        ]);
        let out = convert_default(&doc);
        assert_eq!(out.warnings, []);
        assert_no_syntax_errors(&out.main_source);
        assert!(body(&out.main_source).contains("#heading(level: 1)[$]$#strong[a]]"));
        assert!(out.main_source.contains("#list[$ [ x $]"));
        assert!(body(&out.main_source).contains("#link(\"https://example.com\")[$x]$]"));
    }

    #[test]
    fn locates_invalid_math_in_innermost_block_of_containers() {
        // リストの項目・引用・表のセルの中の段落にある式は、いちばん内側のブロック（段落）を指す
        let bad = |id: &str| math_with_id(id, false, "a$ b $c");
        let doc = document(vec![
            BlockNode::BulletList(ListBlock {
                id: "l".into(),
                items: vec![ListItem {
                    id: "i".into(),
                    children: vec![
                        paragraph_of("lp1", vec![math_inline("x"), bad("b1")]),
                        paragraph_of("lp2", vec![bad("b2")]),
                    ],
                }],
            }),
            BlockNode::Blockquote(tepst_model::BlockquoteBlock {
                id: "q".into(),
                children: vec![paragraph_of(
                    "qp",
                    vec![text("a", &[]), math_inline("y"), bad("b3")],
                )],
            }),
            BlockNode::Table(TableBlock {
                id: "t".into(),
                header_rows: 0,
                header_columns: 0,
                rows: vec![TableRow {
                    id: "r".into(),
                    cells: vec![TableCell {
                        id: "c".into(),
                        col_span: 1,
                        row_span: 1,
                        children: vec![
                            paragraph_of("cp", vec![bad("b4")]),
                            math_block("cm", "a$ b $c"),
                        ],
                    }],
                }],
            }),
            paragraph_of("p", vec![bad("b5")]),
        ]);
        let out = convert_default(&doc);
        assert_no_syntax_errors(&out.main_source);
        let located: Vec<_> = out
            .warnings
            .iter()
            .map(|warning| match &warning.kind {
                ConvertWarningKind::InvalidMath { math_id, .. } => {
                    (warning.block_id.as_deref(), math_id.as_str())
                }
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(
            located,
            [
                (Some("lp1"), "b1"),
                (Some("lp2"), "b2"),
                (Some("qp"), "b3"),
                (Some("cp"), "b4"),
                (Some("cm"), "cm-math"),
                (Some("p"), "b5"),
            ]
        );
    }

    #[test]
    fn moves_trailing_punctuation_into_display_math() {
        let display = |src: &str| math_with_id("m", true, src);
        let cases: Vec<(Vec<InlineNode>, &str)> = vec![
            // 句読点を式の内側へ移し、テキストの残りは式の後ろに出す
            (
                vec![text("a", &[]), display("x"), text(", b", &[])],
                "a$ x, $\\u{20}b",
            ),
            // 移す字のマークは外す
            (
                vec![display("x"), text(".", &[TextMark::Bold]), text("c", &[])],
                "$ x. $c",
            ),
            (
                vec![display("x"), text(".b", &[TextMark::Bold])],
                "$ x. $#strong[b]",
            ),
            // 既定の対象に無い字は移さない
            (vec![display("x"), text("。", &[])], "$ x $。"),
            // 直後がテキストでなければ移さない
            (
                vec![
                    display("x"),
                    InlineNode::Link {
                        url: "https://example.com".into(),
                        children: vec![text(",", &[])],
                    },
                ],
                "$ x $#link(\"https://example.com\")[,]",
            ),
            // インラインの数式では移さない
            (vec![math_inline("x"), text(",", &[])], "$x$,"),
            // 行コメントで終わる式は誤りなので、句読点は枠の後ろに残る
            (
                vec![display("x // c"), text(",", &[])],
                "#block(stroke: 0.5pt + red, inset: 0.5em, width: 100%)[#raw(\"x // c\")],",
            ),
            // エスケープした `\\` の後にも足せる
            (vec![display(r"a \\"), text(",", &[])], r"$ a \\, $"),
            // 誤った式では移さず、句読点は枠の後ろに出す（ADR-0011 の決定 7）
            (
                vec![display("a$ b $c"), text(",", &[])],
                "#block(stroke: 0.5pt + red, inset: 0.5em, width: 100%)[#raw(\"a$ b $c\")],",
            ),
        ];
        for (children, expected) in cases {
            let source = inline_source(children.clone());
            assert_eq!(source, expected, "{children:?}");
            assert_no_syntax_errors(&source);
        }
    }

    #[test]
    fn follows_trailing_punctuation_setting() {
        let mut doc = document(vec![paragraph_of(
            "p",
            vec![math_with_id("m", true, "x"), text("。,", &[])],
        )]);
        doc.settings.math.trailing_punctuation = vec!["。".into()];
        assert_eq!(body(&convert_default(&doc).main_source), "$ x。 $,\n");
        doc.settings.math.trailing_punctuation.clear();
        assert_eq!(body(&convert_default(&doc).main_source), "$ x $。,\n");
        doc.settings.math.trailing_punctuation = vec!["!".into()];
        assert!(matches!(
            convert(&doc, &ConvertOptions::default()),
            Err(TepstError::InvalidDocument { .. })
        ));
    }

    #[test]
    fn keeps_display_math_inside_paragraph() {
        // 別行数式の前後を空行で区切らず、数式のソースマップのエントリも作らない（03 §2.7）
        let doc = document(vec![paragraph_of(
            "p",
            vec![text("a", &[]), math_with_id("m", true, "x"), text("b", &[])],
        )]);
        let out = convert_default(&doc);
        assert_eq!(body(&out.main_source), "a$ x $b\n");
        assert_eq!(mapped_sources(&out), [("p", "a$ x $b")]);
    }

    #[test]
    fn indents_top_level_paragraphs_with_paragraph_function() {
        let item = |id: &str, children| ListItem {
            id: id.into(),
            children,
        };
        let body_blocks = vec![
            BlockNode::Heading(HeadingBlock {
                id: "h".into(),
                level: 1,
                children: vec![text("見出し", &[])],
            }),
            paragraph("p1", &["本文]"]),
            // 別行数式で始まる段落・空の段落には入れない
            paragraph_of("p2", vec![math_with_id("m", true, "x"), text("続き", &[])]),
            paragraph("p3", &[]),
            paragraph_of("p4", vec![text("a", &[]), math_with_id("m2", true, "y")]),
            BlockNode::Paragraph(ParagraphBlock {
                id: "p5".into(),
                align: Some(ParagraphAlign::Center),
                children: vec![text("中央", &[])],
            }),
            // リストの項目・引用の中の段落には入れない
            BlockNode::BulletList(ListBlock {
                id: "l".into(),
                items: vec![item("i", vec![paragraph("lp", &["項目"])])],
            }),
            BlockNode::Blockquote(tepst_model::BlockquoteBlock {
                id: "q".into(),
                children: vec![paragraph("qp", &["引用"])],
            }),
        ];
        let mut doc = document(body_blocks);
        let plain = convert_default(&doc);
        assert!(!plain.main_source.contains("tepst-par"));
        doc.settings.text.first_line_indent = Some("1em".into());
        let out = convert_default(&doc);
        assert!(
            out.main_source
                .contains("#let tepst-par(body) = { h(1em); body }\n")
        );
        insta::assert_snapshot!("first_line_indent", body(&out.main_source));
        assert_no_syntax_errors(&out.main_source);
        // 字下げの関数もソースマップの段落の範囲に入る
        let sources = mapped_sources(&out);
        assert!(
            sources.contains(&("p1", "#tepst-par[本文\\]]")),
            "{sources:?}"
        );
    }

    #[test]
    fn omits_source_map_when_not_requested() {
        let doc = document(vec![paragraph("p", &["a"])]);
        let options = ConvertOptions {
            emit_source_map: false,
            ..ConvertOptions::default()
        };
        let out = convert(&doc, &options).unwrap();
        assert_eq!(body(&out.main_source), "a\n");
        assert_eq!(out.source_map.entries(), []);
    }

    #[test]
    fn snapshot_single_paragraph_fixture() {
        let json = include_str!("../../tepst-model/tests/fixtures/v1/paragraph.json");
        let out = convert_default(&load_fixture(json));
        insta::assert_snapshot!("single_paragraph_fixture", out.main_source);
        let start = body_start(&out.main_source);
        assert_eq!(
            out.source_map.entries(),
            &[SourceMapEntry {
                byte_range: start..start + "こんにちは、Tepst。".len(),
                node_id: "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d".into(),
                kind: SourceMapBlockKind::Other,
            }]
        );
    }

    #[test]
    fn snapshot_multiple_paragraphs_with_special_characters() {
        let doc = document(vec![
            paragraph(
                "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b71",
                &["First paragraph with ", "*bold*", " and #code."],
            ),
            paragraph(
                "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b72",
                &["1. Not a list, $x + y$, https://typst.app, and ..."],
            ),
        ]);
        let out = convert_default(&doc);
        insta::assert_snapshot!("multiple_paragraphs_special_chars", out.main_source);

        // 2 回変換しても同じ出力になること（決定性、08 §2.1）
        assert_eq!(out, convert_default(&doc));

        assert_eq!(
            mapped_sources(&out),
            [
                (
                    "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b71",
                    r"First paragraph with \*bold\* and \#code."
                ),
                (
                    "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b72",
                    r"1\. Not a list, \$x + y\$, https:\//typst.app, and \.\.."
                )
            ]
        );
    }
}
