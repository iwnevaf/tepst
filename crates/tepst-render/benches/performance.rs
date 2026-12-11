// 初版: Codex / GPT-6.2 Sol / 2026-11-28 (#145)

//! 同梱フォントでのプレビュー・PDF 出力・数式描画の計測。

#[path = "../tests/common/mod.rs"]
mod common;

use std::sync::Arc;

use criterion::{BatchSize, Criterion, criterion_group, criterion_main};
use tepst_model::{
    BlockNode, CheckOptions, Document, DocumentMeta, InlineNode, MathMode, MathRenderRequest,
    MathRenderResult, MathStyle, MathSyntax, ParagraphBlock, PdfOptions, PreviewOptions,
};
use tepst_render::{MathEngine, MemoryAssetProvider, MemoryPackageProvider, Session};

const SAMPLE: &str = "この文書では日本語の編集と組版にかかる時間を測ります。文字の幅や句読点の位置、段落の折り返しも確認します。";
const EDITS: &str =
    "各初全新日本語編集組版時間文字幅句読点位置段落折確認上下左右東西南北曜日春夏秋冬山川空海";

fn replace_first_character(doc: &mut Document, replacement: char) {
    let BlockNode::Paragraph(first) = &mut doc.body[0] else {
        panic!("先頭の段落がありません");
    };
    let InlineNode::Text { text, .. } = &mut first.children[0] else {
        panic!("先頭の文字列がありません");
    };
    text.replace_range(..'第'.len_utf8(), replacement.encode_utf8(&mut [0; 4]));
}

fn document(pages: u32) -> Document {
    let mut body = Vec::new();
    for page in 0..pages {
        if page > 0 {
            body.push(BlockNode::PageBreak {
                id: format!("break-{page}"),
            });
        }
        for paragraph in 0..3 {
            body.push(BlockNode::Paragraph(ParagraphBlock {
                id: format!("text-{page}-{paragraph}"),
                align: None,
                children: vec![InlineNode::Text {
                    text: format!("第{page}ページ。{}", SAMPLE.repeat(9)),
                    marks: Vec::new(),
                }],
            }));
        }
    }
    Document::new(
        DocumentMeta::new("2026-11-28T00:00:00Z", "tepst/1.0.0"),
        body,
    )
}

fn performance(criterion: &mut Criterion) {
    let fonts = common::bundled_fonts();
    assert_eq!(fonts.missing_required_families(), Vec::<String>::new());
    let session = || {
        Session::new(
            fonts.clone(),
            Arc::new(MemoryAssetProvider::new()),
            Arc::new(MemoryPackageProvider::new()),
        )
    };
    let mut japanese = document(10);
    let mut preview = session();
    let options = PreviewOptions {
        generation: 0,
        is_full_refresh: false,
    };
    let initial = preview
        .preview(&japanese, &options)
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(initial.pages.len(), 10, "{:?}", initial.diagnostics);
    replace_first_character(&mut japanese, '各');
    let updated = preview
        .preview(&japanese, &options)
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(updated.pages.len(), 10, "{:?}", updated.diagnostics);
    assert!(updated.pages[0].svg.is_some());
    assert!(updated.pages[1..].iter().all(|page| page.svg.is_none()));
    // 同じコンパイル結果を毎回使わないよう、既定のキャッシュの寿命より長い周期で文字を替える。
    let mut edits = EDITS.chars().skip(1).cycle();
    criterion.bench_function("preview/10_pages_one_character", |bencher| {
        bencher.iter(|| {
            replace_first_character(&mut japanese, edits.next().unwrap_or('各'));
            preview
                .preview(&japanese, &options)
                .unwrap_or_else(|error| panic!("{error:?}"))
        });
    });

    let pdf = document(100);
    let checked = session()
        .check(&pdf, &CheckOptions { generation: 0 })
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(checked.page_count, Some(100), "{:?}", checked.diagnostics);
    criterion.bench_function("pdf/100_pages", |bencher| {
        bencher.iter_batched_ref(
            || {
                typst::comemo::evict(0);
                session()
            },
            |session| {
                session
                    .export_pdf(&pdf, &PdfOptions::default())
                    .unwrap_or_else(|error| panic!("{error:?}"))
            },
            BatchSize::PerIteration,
        );
    });

    let mut math = MathEngine::new(fonts);
    let style = japanese.settings.text;
    let mut index = 0_u64;
    criterion.bench_function("math/one_inline_formula", |bencher| {
        bencher.iter_batched_ref(
            || {
                index += 1;
                // 数式だけなら comemo が期限切れにならないので、計測区間の外で定期的に空にする。
                if index.is_multiple_of(100) {
                    typst::comemo::evict(0);
                }
                // 式全体がキャッシュに当たらないよう定数を変える。
                MathRenderRequest {
                    src: format!("sum_(k=1)^n (x_k^2 + {index}) / sqrt(k + 1)"),
                    syntax: MathSyntax::Typst,
                    mode: MathMode::Inline,
                    style: MathStyle {
                        font: style.font.clone(),
                        size: style.size.clone(),
                        lang: style.lang.clone(),
                        leading: style.leading.clone(),
                    },
                }
            },
            |request| {
                let result = math
                    .render(request)
                    .unwrap_or_else(|error| panic!("{error:?}"));
                assert!(
                    matches!(result, MathRenderResult::Rendered { .. }),
                    "{result:?}"
                );
                result
            },
            BatchSize::PerIteration,
        );
    });
}

criterion_group!(benches, performance);
criterion_main!(benches);
