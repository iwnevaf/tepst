// 初版: Claude Code / Opus 5.5 / 2026-11-18 (#107)

//! 文書設定のプリアンブル（`docs/03_rust_engine.md` §2.9）が組版に効くことを確かめる。

use std::collections::{BTreeMap, BTreeSet};
use std::str::FromStr;

use tepst_convert::{NUMBERING_SYMBOLS, PAPER_NAMES};
use tepst_model::{
    BlockNode, Document, DocumentMeta, HeadingBlock, InlineNode, MathMode, MathRenderRequest,
    MathRenderResult, MathStyle, MathSyntax, PageOrientation, ParagraphBlock, TextMark, TitleBlock,
};
use typst::layout::{Abs, Frame, FrameItem, Paper, Point};
use typst::model::NumberingPattern;
use typst::text::{Lang, TextItem};

use super::*;
use crate::provider::StaticFontProvider;
use crate::provider::tests::{bundled_fonts, default_fonts};

fn text(text: &str, marks: &[TextMark]) -> InlineNode {
    InlineNode::Text {
        text: text.to_owned(),
        marks: marks.to_vec(),
    }
}

fn paragraph(id: &str, children: Vec<InlineNode>) -> BlockNode {
    BlockNode::Paragraph(ParagraphBlock {
        id: id.into(),
        align: None,
        children,
    })
}

fn heading(id: &str, title: &str) -> BlockNode {
    BlockNode::Heading(HeadingBlock {
        id: id.into(),
        level: 1,
        children: vec![text(title, &[])],
    })
}

fn document(body: Vec<BlockNode>) -> Document {
    Document::new(
        DocumentMeta::new("2026-11-18T00:00:00Z", "tepst/1.0.0"),
        body,
    )
}

/// 文書を `Session` と同じ手順（和文フォントの判定を含む）でコンパイルする。
fn compile(session: &mut Session, doc: &Document) -> PagedDocument {
    let compiled = session.compile(doc, false).unwrap();
    compiled
        .document
        .unwrap_or_else(|| panic!("{:?}\n{}", compiled.diagnostics, session.typst_source()))
}

/// ページの中の文字の並び（ページの中の位置と一緒に）。
fn text_items(frame: &Frame, offset: Point, out: &mut Vec<(Point, TextItem)>) {
    for (pos, item) in frame.items() {
        let abs = offset + *pos;
        match item {
            FrameItem::Group(group) => text_items(&group.frame, abs, out),
            FrameItem::Text(text) => out.push((abs, text.clone())),
            FrameItem::Shape(..)
            | FrameItem::Image(..)
            | FrameItem::Link(..)
            | FrameItem::Tag(..) => {}
        }
    }
}

fn all_text_items(document: &PagedDocument) -> Vec<(Point, TextItem)> {
    let mut items = Vec::new();
    for page in document.pages() {
        text_items(&page.frame, Point::zero(), &mut items);
    }
    items
}

fn family(item: &TextItem) -> &str {
    item.font.font().info().family.as_str()
}

fn close(a: Abs, b: Abs) -> bool {
    (a - b).abs() < Abs::pt(0.01)
}

// 用紙の名前の一覧（tepst-convert）が、どれも Typst で読める
#[test]
fn paper_names_are_known_to_typst() {
    for name in PAPER_NAMES {
        assert!(Paper::from_str(name).is_ok(), "{name}");
    }
    // 一覧から欠けた用紙が無いことは確かめられない（Typst は一覧を公開しない）ので、数だけ写した時点と比べる
    assert_eq!(PAPER_NAMES.len(), 107);
}

// 番号の数を表す文字の一覧（tepst-convert）が、Typst と一致する
#[test]
fn numbering_symbols_match_typst() {
    let mut buffer = [0; 4];
    for c in (0..=0x10_FFFF).filter_map(char::from_u32) {
        let pattern = c.encode_utf8(&mut buffer);
        assert_eq!(
            NumberingPattern::from_str(pattern).is_ok(),
            NUMBERING_SYMBOLS.contains(&c),
            "{c:?}"
        );
    }
}

// ページ・文字・見出しの設定が組版に効く
#[test]
fn settings_take_effect() {
    let mut session = Session::new(
        Arc::new(bundled_fonts()),
        Arc::new(MemoryAssetProvider::new()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let mut doc = document(vec![
        heading("h", "Intro"),
        paragraph("p", vec![text("Hello", &[])]),
    ]);
    doc.settings.page.paper = "a5".into();
    doc.settings.page.orientation = PageOrientation::Landscape;
    doc.settings.text.size = "12pt".into();
    doc.settings.text.lang = "en".into();
    doc.settings.heading.numbering = Some("I.".into());

    let paged = compile(&mut session, &doc);
    let page = &paged.pages()[0].frame;
    // A5（148mm × 210mm）の横向き
    assert!(close(page.width(), Abs::mm(210.0)), "{:?}", page.width());
    assert!(close(page.height(), Abs::mm(148.0)), "{:?}", page.height());
    let items = all_text_items(&paged);
    let hello = items.iter().find(|(_, item)| item.text == "Hello").unwrap();
    assert!(close(hello.1.size, Abs::pt(12.0)));
    assert_eq!(hello.1.lang, Lang::ENGLISH);
    // 左の余白（20mm）
    assert!(close(hello.0.x, Abs::mm(20.0)), "{:?}", hello.0.x);
    // 見出しの番号（`I.`）
    let texts: Vec<&str> = items.iter().map(|(_, item)| item.text.as_str()).collect();
    assert_eq!(texts[0], "I.", "{texts:?}");

    // 番号なし
    doc.settings.heading.numbering = None;
    let paged = compile(&mut session, &doc);
    let items = all_text_items(&paged);
    assert_eq!(items[0].1.text, "Intro");
}

// 表題は中央揃えで、番号が付かず、折り返した行も両端揃えにならない。改行・太字・複数の表題も組める（#482）
#[test]
fn titles_are_centered_without_numbering() {
    let mut session = Session::new(
        Arc::new(bundled_fonts()),
        Arc::new(MemoryAssetProvider::new()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let title = |id: &str, children| {
        BlockNode::Title(TitleBlock {
            id: id.into(),
            children,
        })
    };
    let mut doc = document(vec![
        title(
            "t1",
            vec![
                text("First", &[]),
                InlineNode::HardBreak,
                text("Second", &[]),
            ],
        ),
        heading("h", "Intro"),
        title("t2", vec![text("Another", &[])]),
        // 中身の無い表題も、`document.title` を使わずに組める
        title("t3", vec![]),
        // 折り返す表題
        title("t4", vec![text("word ".repeat(40).trim_end(), &[])]),
    ]);
    doc.settings.text.size = "12pt".into();
    doc.settings.text.justify = true;
    doc.settings.heading.numbering = Some("1.".into());

    let paged = compile(&mut session, &doc);
    let page_width = paged.pages()[0].frame.width();
    let items = all_text_items(&paged);
    for expected in ["First", "Second", "Another"] {
        let (position, item) = items
            .iter()
            .find(|(_, item)| item.text == expected)
            .unwrap();
        assert!(close(item.size, Abs::pt(12.0 * 1.7)), "{expected}");
        let center = position.x + item.width() / 2.0;
        assert!(close(center, page_width / 2.0), "{expected}: {center:?}");
    }
    let (first, second) = (
        items.iter().position(|(_, item)| item.text == "First"),
        items.iter().position(|(_, item)| item.text == "Second"),
    );
    assert!(items[first.unwrap()].0.y < items[second.unwrap()].0.y);
    // 番号は見出しの直前の `1.` だけ（表題に付いて見出しの番号が進むことも無い）
    let numbers: Vec<_> = items
        .iter()
        .enumerate()
        .filter(|(_, (_, item))| item.text.chars().all(|c| c.is_ascii_digit() || c == '.'))
        .map(|(index, (_, item))| (item.text.as_str(), items[index + 1].1.text.as_str()))
        .collect();
    assert_eq!(numbers, [("1.", "Intro")]);
    // 折り返した 1 行目は、左右の余白まで広がらない
    let (position, _) = items
        .iter()
        .find(|(_, item)| item.text.starts_with("word"))
        .unwrap();
    assert!(position.x > Abs::mm(20.5), "{:?}", position.x);
}

// 設定の誤りは、コンパイルの前に文書の誤りにする
#[test]
fn invalid_settings_are_rejected_before_compiling() {
    let mut session = Session::new(
        Arc::new(bundled_fonts()),
        Arc::new(MemoryAssetProvider::new()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let mut doc = document(vec![paragraph("p", vec![text("a", &[])])]);
    doc.settings.page.paper = "b99".into();
    assert!(matches!(
        session.compile(&doc, false),
        Err(TepstError::InvalidDocument { .. })
    ));
}

// 和文フォントを持たない文書（Typst の既定のフォント）では、和文フォントの形を出さない
#[test]
fn no_cjk_rules_without_cjk_fonts() {
    let mut session = Session::new(
        Arc::new(default_fonts()),
        Arc::new(MemoryAssetProvider::new()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let doc = document(vec![paragraph("p", vec![text("あ", &[])])]);
    compile(&mut session, &doc);
    assert!(!session.typst_source().contains("covers"));
}

// 文書で指定されたフォントが無いときは、既定のフォントで組み、警告を返す（03 §3.3。#122）
#[test]
fn missing_fonts_fall_back_to_default_fonts_with_warning() {
    let mut session = Session::new(
        Arc::new(bundled_fonts()),
        Arc::new(MemoryAssetProvider::new()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let mut doc = document(vec![paragraph("p", vec![text("Hello、世界", &[])])]);
    doc.settings.text.font = vec!["Libertinus Serif".into()];
    let compiled = session.compile(&doc, false).unwrap();
    let paged = compiled.document.unwrap();
    let items = all_text_items(&paged);
    assert!(
        items
            .iter()
            .any(|(_, item)| item.text.starts_with("Hello") && family(item) == "XITS"),
        "{}",
        session.typst_source()
    );
    assert!(
        items
            .iter()
            .any(|(_, item)| item.text.contains('世') && family(item) == "Noto Serif JP")
    );
    // 警告は変換の 1 件だけ（Typst の `unknown font family` は出ない）
    assert_eq!(compiled.diagnostics.len(), 1, "{:?}", compiled.diagnostics);
    let warning = &compiled.diagnostics[0];
    assert_eq!(warning.severity, tepst_model::DiagnosticSeverity::Warning);
    assert!(
        warning.message.contains("Libertinus Serif"),
        "{}",
        warning.message
    );
    assert_eq!(warning.block_id, None);
}

// 同梱フォントの既定の文書は、警告なしに組める
#[test]
fn default_document_compiles_without_diagnostics() {
    let mut session = Session::new(
        Arc::new(bundled_fonts()),
        Arc::new(MemoryAssetProvider::new()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let doc = document(vec![paragraph(
        "p",
        vec![
            text("和文と English、", &[]),
            InlineNode::Math {
                id: "m1".into(),
                display: false,
                syntax: MathSyntax::Typst,
                src: "sum_(i=1)^n x_i".into(),
            },
        ],
    )]);
    let compiled = session.compile(&doc, false).unwrap();
    assert!(compiled.document.is_some());
    assert_eq!(compiled.diagnostics, []);
}

/// 和文フォントの判定と、日本語の設定が効くことを確かめる（同梱フォントの既定の `settings.text.font`）。
#[test]
fn japanese_settings_take_effect() {
    let fonts = Arc::new(bundled_fonts());
    let mut session = Session::new(
        fonts.clone(),
        Arc::new(MemoryAssetProvider::new()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let cjk = "Noto Serif JP";

    let a_line = "あ".repeat(45);
    let mut doc = document(vec![
        paragraph(
            "fonts",
            vec![
                text("和文の文字と欧文Alpha、", &[]),
                text("太字の「の」", &[TextMark::Bold]),
                InlineNode::Math {
                    id: "m1".into(),
                    display: false,
                    syntax: MathSyntax::Typst,
                    src: "\"の\" + x".into(),
                },
            ],
        ),
        // 行の幅は 45.19 字分（下の余白）。46 字目に行頭禁則の文字を置く。句読点は半角に詰めても
        // 45.5 字分で収まらないので、禁則が無ければ次の行の頭に来る（#267 のレビュー）
        paragraph("kinsoku1", vec![text(&format!("{a_line}。ああ"), &[])]),
        paragraph("kinsoku2", vec![text(&format!("{a_line}、ああ"), &[])]),
        paragraph("kinsoku3", vec![text(&format!("{a_line}っああ"), &[])]),
        paragraph("kinsoku4", vec![text(&format!("{a_line}ーああ"), &[])]),
        paragraph("kinsoku5", vec![text(&format!("{a_line}ゃああ"), &[])]),
        paragraph("spacing", vec![text("漢字Alpha", &[])]),
    ]);
    assert_eq!(doc.settings.text.font, ["XITS", cjk]);
    // A4（595.28pt）から左右 21.3mm（60.38pt）を引いた 474.52pt は、10.5pt の字の 45.19 字分
    doc.settings.page.margin.left = "21.3mm".into();
    doc.settings.page.margin.right = "21.3mm".into();
    assert_eq!(doc.settings.text.lang, "ja");

    // 和文フォントの判定（XITS は「の」を持つが和文フォントではない）
    assert_eq!(
        session.world.font_availability(&doc.settings.text.font).cjk,
        BTreeSet::from([cjk.to_owned()])
    );

    let paged = compile(&mut session, &doc);
    assert!(session.typst_source().contains("covers: regex("));
    let items = all_text_items(&paged);
    let is_cjk = |c: char| matches!(c, '\u{3000}'..='\u{30FF}' | '\u{4E00}'..='\u{9FFF}');

    // 1. 和文の文字は、本文・太字・式の中のどれも和文フォントから来る。欧文は XITS のまま
    let mut cjk_chars = 0;
    for (_, item) in &items {
        for c in item.text.chars().filter(|&c| is_cjk(c)) {
            assert_eq!(family(item), cjk, "{c} ({:?})", item.text);
            cjk_chars += 1;
        }
    }
    assert!(cjk_chars > 100, "{cjk_chars}");
    assert!(
        items
            .iter()
            .any(|(_, item)| item.text == "Alpha" && family(item) == "XITS")
    );
    assert!(items.iter().any(|(_, item)| item.text.contains('の')
        && item.font.font().info().variant.weight.to_number() >= 700));
    // 式の `x` は数式のフォント
    assert!(
        items
            .iter()
            .any(|(_, item)| item.text.contains('𝑥') && family(item) == "XITS Math")
    );

    // 2. 和文の字は文書の言語（ja）で組まれる
    assert!(
        items
            .iter()
            .filter(|(_, item)| item.text.chars().any(is_cjk))
            .all(|(_, item)| item.lang == Lang::JAPANESE)
    );

    // 3. 禁則
    assert_kinsoku(&mut session, &doc.settings, &items, &a_line);

    // 4. 和欧間の空き: 「漢字」の後の「Alpha」は 2 字 + 1/4 字の位置から始まる
    let kanji = items
        .iter()
        .find(|(_, item)| item.text.starts_with("漢字"))
        .unwrap();
    let alpha = items
        .iter()
        .filter(|(pos, item)| item.text == "Alpha" && close(pos.y, kanji.0.y))
        .map(|(pos, _)| *pos)
        .next()
        .unwrap();
    let em = kanji.1.size;
    assert!(
        close(alpha.x - kanji.0.x, em * 2.25),
        "{:?}",
        alpha.x - kanji.0.x
    );

    // 対照: 和文フォントの形が無いと（`cjk_fonts` を渡さない）、XITS が持つ「の」が XITS で組まれる
    // （この確かめ方で問題が見つかる）
    let control = tepst_convert::convert(&doc, &ConvertOptions::default()).unwrap();
    assert!(!control.main_source.contains("covers"));
    session.world.set_main_text(&control.main_source);
    let control = typst::compile::<PagedDocument>(&session.world)
        .output
        .unwrap();
    assert!(
        all_text_items(&control)
            .iter()
            .any(|(_, item)| item.text.contains('の') && family(item) == "XITS")
    );

    // 5. 本文の数式の表示（MathEngine。03 §3.6）でも、式の中の和文は和文フォントから来る（#267 のレビュー）
    assert_math_engine_uses_cjk_font(&mut session, fonts, &doc.settings.text.font, cjk);
}

/// 本文の数式の表示が、文書と同じく式の中の和文を和文フォントで組むことを確かめる。
///
/// `MathEngine::render` は SVG しか返さないので、`MathEngine` と同じ手順（和文フォントの判定と
/// `math_document`）で作ったソースを `session` の world で組んで、字形の出どころを調べる。
fn assert_math_engine_uses_cjk_font(
    session: &mut Session,
    fonts: Arc<StaticFontProvider>,
    font: &[String],
    cjk: &str,
) {
    let style = MathStyle {
        font: font.to_vec(),
        size: "10.5pt".into(),
        lang: "ja".into(),
        leading: "1.0em".into(),
    };
    let src = "\"の\" + x";
    let request = MathRenderRequest {
        src: src.into(),
        syntax: MathSyntax::Typst,
        mode: MathMode::Inline,
        style: style.clone(),
    };
    let mut engine = crate::MathEngine::new(fonts);
    assert!(matches!(
        engine.render(&request).unwrap(),
        MathRenderResult::Rendered { .. }
    ));

    let math = tepst_convert::convert_math(src, MathSyntax::Typst).unwrap();
    let fonts = session.world.font_availability(&style.font);
    let document = tepst_convert::math_document(&math, MathMode::Inline, &style, &fonts).unwrap();
    session.world.set_main_text(&document.source);
    let paged = typst::compile::<PagedDocument>(&session.world)
        .output
        .unwrap();
    let items = all_text_items(&paged);
    assert!(
        items
            .iter()
            .any(|(_, item)| item.text.contains('の') && family(item) == cjk),
        "{}",
        document.source
    );
    assert!(
        items
            .iter()
            .filter(|(_, item)| item.text.contains('の'))
            .all(|(_, item)| family(item) == cjk)
    );
}

/// 各行の先頭の文字。行は文字の縦の位置でまとめる。
fn line_starts(items: &[(Point, TextItem)]) -> Vec<char> {
    let mut lines: BTreeMap<i64, Vec<(Abs, &str)>> = BTreeMap::new();
    for (pos, item) in items {
        #[allow(
            clippy::cast_possible_truncation,
            reason = "ページの中の位置で、i64 に収まる"
        )]
        let key = (pos.y.to_pt() * 100.0).round() as i64;
        lines
            .entry(key)
            .or_default()
            .push((pos.x, item.text.as_str()));
    }
    lines
        .values()
        .filter_map(|line| {
            line.iter()
                .min_by(|a, b| a.0.partial_cmp(&b.0).unwrap())
                .and_then(|(_, text)| text.chars().next())
        })
        .collect()
}

/// 禁則: 行頭に `。`・`、`・`っ`・`ー`・`ゃ` を置かない（[`japanese_settings_take_effect`] の段落）。
fn assert_kinsoku(
    session: &mut Session,
    settings: &tepst_model::DocumentSettings,
    items: &[(Point, TextItem)],
    a_line: &str,
) {
    // 行頭に禁則の文字が無い
    let starts = line_starts(items);
    for forbidden in ['。', '、', 'っ', 'ー', 'ゃ'] {
        assert!(!starts.contains(&forbidden), "{forbidden}: {starts:?}");
    }
    // 禁則の段落はどれも 2 行で、2 行目は「あ」から始まる（追い出しか、句読点のぶら下げ）
    assert_eq!(
        starts.iter().filter(|&&c| c == 'あ').count(),
        10,
        "{starts:?}"
    );
    // 対照: 禁則の文字の代わりに「い」を置くと、46 字目が次の行の頭に来る（行の幅が 45 字で折れる）
    let mut wide = document(vec![paragraph(
        "control",
        vec![text(&format!("{a_line}いああ"), &[])],
    )]);
    wide.settings = settings.clone();
    let wide = all_text_items(&compile(session, &wide));
    assert_eq!(line_starts(&wide), ['あ', 'い']);
}

/// 和文フォントに `covers` を付けた形（03 §2.9）の組版の速さを、付けない形と比べる。通常のテストでは実行しない。
///
/// ```text
/// cargo test --release -p tepst-render covers_timing -- --ignored --nocapture
/// ```
///
/// 和文の 10 ページの文書（約 1.8 万字）の先頭の 1 文字を変えて、変換とコンパイル（SVG は作らない）の時間を測る。
/// 2 回の空回しの後、12 回の中央値を出す。2 つの形を交互に 2 回ずつ測る。結果は 03 §2.9 に書いた（#122）。
#[test]
#[ignore = "計測。release で手で実行する"]
#[expect(clippy::print_stdout, reason = "計測の結果を表示する")]
fn covers_timing() {
    const SAMPLE: &str = "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。Typst と Tepst で組む。";
    let doc = |marker: usize| {
        let body = (0..34)
            .map(|index| {
                let marker = if index == 0 { marker } else { 0 };
                paragraph(
                    &format!("p{index}"),
                    vec![text(&format!("{marker}{}", SAMPLE.repeat(6)), &[])],
                )
            })
            .collect();
        document(body)
    };
    let fonts = Arc::new(bundled_fonts());
    // 先に測る方がフォントの読み込みなどで不利にならないよう、交互に 2 回ずつ測る
    for with_covers in [true, false, true, false] {
        let mut session = Session::new(
            fonts.clone(),
            Arc::new(MemoryAssetProvider::new()),
            Arc::new(MemoryPackageProvider::new()),
        );
        let mut times = Vec::new();
        let mut pages = 0;
        let mut first = 0.0;
        for marker in 0..14 {
            let doc = doc(marker);
            let start = std::time::Instant::now();
            let mut options = ConvertOptions {
                fonts: session.world.font_availability(&doc.settings.text.font),
                ..ConvertOptions::default()
            };
            if !with_covers {
                options.fonts.cjk.clear();
            }
            let converted = tepst_convert::convert(&doc, &options).unwrap();
            assert_eq!(converted.main_source.contains("covers"), with_covers);
            session.world.set_main_text(&converted.main_source);
            let compiled = typst::compile::<PagedDocument>(&session.world)
                .output
                .unwrap();
            session.evict();
            if marker == 0 {
                first = start.elapsed().as_secs_f64() * 1000.0;
            }
            if marker >= 2 {
                times.push(start.elapsed().as_secs_f64() * 1000.0);
            }
            pages = compiled.pages().len();
        }
        times.sort_by(f64::total_cmp);
        println!(
            "covers: {with_covers}, ページ数: {pages}, 最初: {first:.1} ms, 1 文字の変更の中央値: {:.1} ms（最小 {:.1}、最大 {:.1}）",
            f64::midpoint(times[5], times[6]),
            times[0],
            times[times.len() - 1]
        );
    }
}

/// 段落の中の別行数式・句読点の移動・各段落の字下げ（03 §2.7・§2.9、ADR-0011）が組版に効く。
#[test]
fn display_math_in_paragraph_with_punctuation_and_indent() {
    let math = |id: &str, src: &str| InlineNode::Math {
        id: id.into(),
        display: true,
        syntax: MathSyntax::Typst,
        src: src.into(),
    };
    let mut doc = document(vec![
        heading("h", "見出し"),
        paragraph(
            "p1",
            vec![
                text("本文", &[]),
                math("m1", "x = 1"),
                text(",", &[TextMark::Bold]),
                text("続き", &[]),
            ],
        ),
        paragraph("p2", vec![text("新しい段落", &[])]),
        paragraph("p3", vec![math("m2", "y"), text("後", &[])]),
    ]);
    doc.settings.text.first_line_indent = Some("2em".into());
    let mut session = Session::new(
        Arc::new(bundled_fonts()),
        Arc::new(MemoryAssetProvider::new()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let compiled = session.compile(&doc, false).unwrap();
    assert_eq!(compiled.diagnostics, [], "{}", session.typst_source());
    let items = all_text_items(&compile(&mut session, &doc));
    let start_of = |c: char| {
        items
            .iter()
            .find(|(_, item)| item.text.starts_with(c))
            .map_or_else(
                || panic!("{c}"),
                |(pos, item)| (pos.x, family(item).to_owned()),
            )
    };
    // 左の余白（既定は 20mm）
    let left = Abs::mm(20.0);
    let indent = Abs::pt(10.5 * 2.0);
    // 見出しの直後の段落と新しい段落は字下げし、別行数式の後の続きと、別行数式で始まる段落は字下げしない
    for (c, indented) in [('本', true), ('続', false), ('新', true), ('後', false)] {
        let (x, _) = start_of(c);
        let expected = if indented { left + indent } else { left };
        assert!(close(x, expected), "{c}: {x:?} != {expected:?}");
    }
    // 句読点は式の内側に移り、数式のフォントで組まれる
    let (_, comma_font) = start_of(',');
    assert_eq!(comma_font.to_lowercase(), "xits math");
}
