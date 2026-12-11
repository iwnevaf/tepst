// 初版: Claude Code / claude-opus-5-5 / 2026-11-10 (#126)

//! 本文の数式の描画（`docs/03_rust_engine.md` §3.6、ADR-0008）。
//!
//! 式 1 つを最小の文書（`tepst_convert::math_document`）にしてコンパイルし、SVG と大きさを返す。
//! [`Session`](crate::Session) と別の型にし、文書の状態（他のブロック・アセット・パッケージ・今日の日付）を
//! 結果に使わない。

use std::ops::Range;
use std::sync::Arc;

use tepst_convert::{MathError, MathErrorKind, check_math_style, convert_math, math_document};
use tepst_model::{
    Diagnostic, DiagnosticSeverity, MathCheckRequest, MathCheckResult, MathErrorCode, MathMode,
    MathRenderRequest, MathRenderResult, TepstError,
};
use typst::WorldExt;
use typst::diag::{Severity, SourceDiagnostic};
use typst::introspection::{MetadataElem, Tag};
use typst::layout::{Abs, Frame, FrameItem};
use typst::math::EquationElem;
use typst_layout::PagedDocument;

use crate::output;
use crate::provider::{FontProvider, MemoryAssetProvider, MemoryPackageProvider};
use crate::world::TepstWorld;

/// 数式の描画のエンジン。
///
/// 入力（[`MathRenderRequest`]）だけで結果が決まる。`comemo` のキャッシュはプロセスで共有なので、
/// `comemo::evict` は呼ばない。キャッシュは、同じプロセスの [`Session`](crate::Session) がコンパイルのたびに呼ぶ
/// `comemo::evict` で、セッションのキャッシュと一緒に捨てられる（03 §3.6）。
pub struct MathEngine {
    world: TepstWorld,
}

impl MathEngine {
    /// フォントを渡して作る。
    pub fn new(fonts: Arc<dyn FontProvider>) -> Self {
        Self {
            world: TepstWorld::new(
                fonts,
                Arc::new(MemoryAssetProvider::new()),
                Arc::new(MemoryPackageProvider::new()),
            ),
        }
    }

    /// 数式を 1 つだけ最小の文書としてコンパイルし、SVG を作る（03 §3.6）。
    ///
    /// 式の誤り（[`convert_math`] の誤りと、コンパイルの誤り）は `Err` にせず、[`MathRenderResult::Failed`] で返す。
    /// 診断の `range` は `request.src` の中の UTF-16 の範囲で、`src` を指せないときは `None` である。
    ///
    /// # Errors
    ///
    /// `request.style` の値が使えない（文字の大きさ・言語の形が正しくない）ときは `TepstError::InvalidDocument` を
    /// 返す。コンパイルの結果にページが無いときは `TepstError::Internal` を返す。
    pub fn render(&mut self, request: &MathRenderRequest) -> Result<MathRenderResult, TepstError> {
        // `style` は文書の設定の誤りなので、式の誤りより先に検査する（式に誤りがあっても `Err` にする）
        check_math_style(&request.style)?;
        let math = match convert_math(&request.src, request.syntax) {
            Ok(math) => math,
            Err(error) => {
                return Ok(MathRenderResult::Failed {
                    diagnostics: vec![math_error_diagnostic(&request.src, &error)],
                });
            }
        };
        let fonts = self.world.font_availability(&request.style.font);
        let document = math_document(&math, request.mode, &request.style, &fonts)?;
        self.world.set_main_text(&document.source);
        let compiled = typst::compile::<PagedDocument>(&self.world).output;

        // 本体の位置（生成した文書の中のバイト位置）を `src` の中の位置に直す。LaTeX の式と中身の無い
        // ディスプレイの式は、`src` を指せない
        let body = document
            .body_start
            .zip(math.src_start())
            .map(|(body_start, src_start)| BodyPosition {
                body_start,
                body_len: math.as_str().len(),
                src_start,
            });
        let compiled = match compiled {
            Ok(compiled) => compiled,
            Err(errors) => {
                return Ok(MathRenderResult::Failed {
                    diagnostics: errors
                        .iter()
                        .map(|error| self.compile_diagnostic(&request.src, body.as_ref(), error))
                        .collect(),
                });
            }
        };

        let page = compiled
            .pages()
            .first()
            .ok_or_else(|| TepstError::Internal {
                message: "数式の文書にページがありません".to_owned(),
            })?;
        let frame = &page.frame;
        let baseline = match request.mode {
            // 行のベースライン。Typst が段落の中で式を置く位置と同じで、式の開始の印（タグ）がそこに置かれる
            MathMode::Inline => equation_start_y(frame, Abs::zero()),
            // ディスプレイの式はブロックで、行のベースラインを持たない。本体の後ろに置いた印（`math_document` の
            // `DISPLAY_BASELINE_MARKER`）の位置、つまり最後の行のベースラインにする。文書で式の直後の句読点が
            // 並ぶ位置で、エディタは式の右端に描く句読点をここにそろえる（#638）
            MathMode::Display => last_metadata_start_y(frame, Abs::zero()),
        }
        // 印が見つからない（中身の無いディスプレイの式）ときは、CSS の、行を持たない inline-block と同じく下端にする
        .map_or(frame.height(), |y| y.clamp(Abs::zero(), frame.height()));
        Ok(MathRenderResult::Rendered {
            svg: output::page_svg(page),
            width_pt: frame.width().to_pt(),
            height_pt: frame.height().to_pt(),
            baseline_pt: baseline.to_pt(),
        })
    }

    /// コンパイルの誤りを診断にする。範囲は、式の本体の中を指すときだけ `src` の中の UTF-16 の範囲にする。
    fn compile_diagnostic(
        &self,
        src: &str,
        body: Option<&BodyPosition>,
        diagnostic: &SourceDiagnostic,
    ) -> Diagnostic {
        let range = body.and_then(|body| {
            let range = self.world.range(diagnostic.span)?;
            let src_range = body.to_src(range)?;
            output::to_utf16_range(src, src_range)
        });
        Diagnostic {
            severity: match diagnostic.severity {
                Severity::Error => DiagnosticSeverity::Error,
                Severity::Warning => DiagnosticSeverity::Warning,
            },
            message: diagnostic.message.to_string(),
            block_id: None,
            math_id: None,
            range,
            hints: diagnostic
                .hints
                .iter()
                .map(|hint| hint.v.to_string())
                .collect(),
        }
    }
}

/// 生成した文書の中での、式の本体の位置。
struct BodyPosition {
    /// 文書の中で本体が始まるバイト位置。
    body_start: usize,
    /// 本体のバイト数。
    body_len: usize,
    /// `src` の中で本体が始まるバイト位置。
    src_start: usize,
}

impl BodyPosition {
    /// 文書の中のバイト範囲を `src` の中のバイト範囲にする。本体の外を指すなら `None`。
    fn to_src(&self, range: Range<usize>) -> Option<Range<usize>> {
        let start = range.start.checked_sub(self.body_start)?;
        let end = range.end.checked_sub(self.body_start)?;
        (end <= self.body_len).then(|| start + self.src_start..end + self.src_start)
    }
}

/// 数式 1 つの書き方だけを検査する（`EngineApi.checkMath`。03 §2.7、ADR-0011 の決定 7）。
///
/// [`convert_math`] の結果だけを返し、コンパイルはしない。範囲は `request.src` の中の UTF-16 の範囲にする。
///
/// # Errors
///
/// [`convert_math`] が返さないはずの誤り（実行時の誤り）が返ったときは `TepstError::Internal` を返す。
pub fn check_math(request: &MathCheckRequest) -> Result<MathCheckResult, TepstError> {
    let Err(error) = convert_math(&request.src, request.syntax) else {
        return Ok(MathCheckResult::Valid);
    };
    let kind = match &error.kind {
        MathErrorKind::Syntax { .. } => MathErrorCode::Syntax,
        MathErrorKind::NotSingleEquation => MathErrorCode::NotSingleEquation,
        MathErrorKind::CodeNotAllowed => MathErrorCode::CodeNotAllowed,
        MathErrorKind::LatexNotAllowed => MathErrorCode::LatexNotAllowed,
        MathErrorKind::TooComplex => MathErrorCode::TooComplex,
        MathErrorKind::UnsupportedCommand { .. } => MathErrorCode::UnsupportedCommand,
        MathErrorKind::ConversionFailed => MathErrorCode::ConversionFailed,
        MathErrorKind::Runtime { .. } => {
            return Err(TepstError::Internal {
                message: format!("数式の書き方の検査が実行時の誤りを返しました: {error}"),
            });
        }
    };
    Ok(MathCheckResult::Invalid {
        kind,
        message: error.to_string(),
        range: error
            .range
            .and_then(|range| output::to_utf16_range(&request.src, range)),
    })
}

/// `convert_math` の誤りを診断にする。
fn math_error_diagnostic(src: &str, error: &MathError) -> Diagnostic {
    Diagnostic {
        severity: DiagnosticSeverity::Error,
        message: error.to_string(),
        block_id: None,
        math_id: None,
        range: error
            .range
            .clone()
            .and_then(|range| output::to_utf16_range(src, range)),
        hints: Vec::new(),
    }
}

/// 式（`EquationElem`）の開始の印の縦の位置（フレームの上端から）。
fn equation_start_y(frame: &Frame, offset: Abs) -> Option<Abs> {
    frame.items().find_map(|(pos, item)| match item {
        FrameItem::Tag(Tag::Start(content, _)) if content.is::<EquationElem>() => {
            Some(offset + pos.y)
        }
        FrameItem::Group(group) => equation_start_y(&group.frame, offset + pos.y),
        _ => None,
    })
}

/// 最後の `metadata` の開始の印（タグ）の縦の位置。ディスプレイの式のベースラインの印（`DISPLAY_BASELINE_MARKER`）を探す
fn last_metadata_start_y(frame: &Frame, offset: Abs) -> Option<Abs> {
    frame.items().rev().find_map(|(pos, item)| match item {
        FrameItem::Tag(Tag::Start(content, _)) if content.is::<MetadataElem>() => {
            Some(offset + pos.y)
        }
        FrameItem::Group(group) => last_metadata_start_y(&group.frame, offset + pos.y),
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use tepst_convert::{DISPLAY_BASELINE_MARKER, FontAvailability};
    use tepst_model::{MathStyle, MathSyntax};
    use typst::layout::Point;

    use super::*;
    use crate::provider::tests::bundled_fonts;

    fn engine() -> MathEngine {
        MathEngine::new(Arc::new(bundled_fonts()))
    }

    fn style() -> MathStyle {
        MathStyle {
            font: vec!["XITS".into()],
            size: "10.5pt".into(),
            lang: "en".into(),
            leading: "1.0em".into(),
        }
    }

    fn request(src: &str, syntax: MathSyntax, mode: MathMode) -> MathRenderRequest {
        MathRenderRequest {
            src: src.into(),
            syntax,
            mode,
            style: style(),
        }
    }

    fn typst(src: &str, mode: MathMode) -> MathRenderRequest {
        request(src, MathSyntax::Typst, mode)
    }

    /// 描画できたときの (幅, 高さ, ベースライン)。
    fn rendered(result: &MathRenderResult) -> (f64, f64, f64) {
        match result {
            MathRenderResult::Rendered {
                svg,
                width_pt,
                height_pt,
                baseline_pt,
            } => {
                assert!(svg.starts_with("<svg"), "{svg}");
                (*width_pt, *height_pt, *baseline_pt)
            }
            MathRenderResult::Failed { diagnostics } => panic!("描画できない: {diagnostics:?}"),
        }
    }

    fn failed(result: &MathRenderResult) -> &[Diagnostic] {
        match result {
            MathRenderResult::Failed { diagnostics } => diagnostics,
            MathRenderResult::Rendered { .. } => panic!("描画できてしまった"),
        }
    }

    #[test]
    fn checks_math_syntax_without_compiling() {
        let check = |src: &str, syntax| {
            check_math(&MathCheckRequest {
                src: src.into(),
                syntax,
            })
            .unwrap()
        };
        assert_eq!(check("x,", MathSyntax::Typst), MathCheckResult::Valid);
        // 組版のときの誤り（未定義の名前）は検査しない
        assert_eq!(check("alp", MathSyntax::Typst), MathCheckResult::Valid);
        // 範囲は `src` の中の UTF-16 の位置
        let MathCheckResult::Invalid { kind, range, .. } = check("😀 a$ b $c", MathSyntax::Typst)
        else {
            panic!()
        };
        assert_eq!(kind, MathErrorCode::NotSingleEquation);
        assert_eq!(range, Some(4..5));
        assert!(matches!(
            check("#x", MathSyntax::Typst),
            MathCheckResult::Invalid {
                kind: MathErrorCode::CodeNotAllowed,
                range: Some(_),
                ..
            }
        ));
        // LaTeX の式の誤りは範囲を持たない
        assert!(matches!(
            check(r"\newcommand{\a}{b}", MathSyntax::Latex),
            MathCheckResult::Invalid {
                kind: MathErrorCode::UnsupportedCommand,
                range: None,
                ..
            }
        ));
    }

    #[test]
    fn renders_inline_math_with_baseline_inside() {
        let result = engine()
            .render(&typst("x^2 + y", MathMode::Inline))
            .unwrap();
        let (width, height, baseline) = rendered(&result);
        assert!(width > 0.0 && height > 0.0);
        assert!(0.0 < baseline && baseline < height, "{baseline} / {height}");
    }

    #[test]
    fn display_math_uses_display_style() {
        let mut engine = engine();
        let src = "sum_(i=0)^n x_i";
        let (_, inline_height, _) =
            rendered(&engine.render(&typst(src, MathMode::Inline)).unwrap());
        let (_, display_height, baseline) =
            rendered(&engine.render(&typst(src, MathMode::Display)).unwrap());
        // ディスプレイでは添字が上下に付き、高くなる。下の添字があるので、ベースラインは下端より上にある
        assert!(display_height > inline_height);
        assert!(
            0.0 < baseline && baseline < display_height,
            "{baseline} / {display_height}"
        );
    }

    // ディスプレイの式のベースラインは、最後の行の本体の文字のベースライン（文書で直後の句読点が並ぶ位置。#638）
    #[test]
    fn display_baseline_is_on_last_row() {
        /// 最後に見つかった文字 `name` のベースラインの縦の位置（ページの上端から。pt）
        fn glyph_y(frame: &Frame, offset: Abs, name: &str) -> Option<f64> {
            frame.items().rev().find_map(|(pos, item)| match item {
                FrameItem::Group(group) => glyph_y(&group.frame, offset + pos.y, name),
                FrameItem::Text(text) if text.text == name => Some((offset + pos.y).to_pt()),
                _ => None,
            })
        }
        let mut engine = engine();
        // 分数と上下の添字（上に偏った式・下に偏った式）と、2 行の式。`sin`・`c` は本体の行の文字
        for (src, name) in [
            ("v_0^2 sin 2 theta / g", "sin"),
            ("sum_(k=1)^n k = (n(n+1))/2 sin", "sin"),
            ("x^(a^b) sin", "sin"),
            (r"a \ c + b/d", "\u{1D450}"),
        ] {
            let (_, height, baseline) =
                rendered(&engine.render(&typst(src, MathMode::Display)).unwrap());
            let math = convert_math(src, MathSyntax::Typst).unwrap();
            let source = math_document(
                &math,
                MathMode::Display,
                &style(),
                &FontAvailability::default(),
            )
            .unwrap()
            .source;
            let expected = glyph_y(&first_frame(&source), Abs::zero(), name).unwrap();
            assert!(
                (baseline - expected).abs() < 1e-6,
                "{src}: {baseline} / {expected}"
            );
            assert!(baseline <= height, "{src}: {baseline} / {height}");
        }
    }

    // ベースラインの印は描画を変えない（印を除いた文書と同じ SVG になる。#638）
    #[test]
    fn display_baseline_marker_does_not_change_output() {
        for src in [
            "v_0^2 sin 2 theta / g",
            r"x &= 1 \ &= 2",
            "mat(1, 2; 3, 4)",
            "f(",
            "x'",
        ] {
            let math = convert_math(src, MathSyntax::Typst).unwrap();
            let source = math_document(
                &math,
                MathMode::Display,
                &style(),
                &FontAvailability::default(),
            )
            .unwrap()
            .source;
            let marker = format!(" {DISPLAY_BASELINE_MARKER} $");
            assert!(source.contains(&marker), "{source}");
            let without = source.replace(&marker, " $");
            let svg = |source: &str| {
                let mut world = TepstWorld::new(
                    Arc::new(bundled_fonts()),
                    Arc::new(MemoryAssetProvider::new()),
                    Arc::new(MemoryPackageProvider::new()),
                );
                world.set_main_text(source);
                let document = typst::compile::<PagedDocument>(&world).output.unwrap();
                output::page_svg(&document.pages()[0])
            };
            assert_eq!(svg(&source), svg(&without), "{src}");
        }
    }

    #[test]
    fn result_depends_only_on_request() {
        let a = typst("frac(1, 2)", MathMode::Inline);
        let b = request(r"\sqrt{x}", MathSyntax::Latex, MathMode::Display);
        let mut engine = engine();
        let first = engine.render(&a).unwrap();
        let _ = engine.render(&b).unwrap();
        let _ = engine.render(&typst("alp", MathMode::Inline)).unwrap();
        assert_eq!(engine.render(&a).unwrap(), first);
        assert_eq!(
            MathEngine::new(Arc::new(bundled_fonts()))
                .render(&a)
                .unwrap(),
            first
        );
    }

    #[test]
    fn style_changes_size() {
        let mut engine = engine();
        let small = typst("x + y", MathMode::Inline);
        let mut large = small.clone();
        large.style.size = "21pt".into();
        let (small_width, ..) = rendered(&engine.render(&small).unwrap());
        let (large_width, ..) = rendered(&engine.render(&large).unwrap());
        assert!(
            (large_width / small_width - 2.0).abs() < 0.01,
            "{small_width} {large_width}"
        );
    }

    // 行間（`style.leading`）は複数行の式の行の間隔に効き、1 行の式には効かない（#266）
    #[test]
    fn style_leading_changes_multiline_math_only() {
        let mut engine = engine();
        let height = |engine: &mut MathEngine, src: &str, leading: &str| {
            let mut request = typst(src, MathMode::Display);
            request.style.leading = leading.into();
            rendered(&engine.render(&request).unwrap()).1
        };
        // 2 行の式。行間を 1em 広げると、高さが 1em（10.5pt）高くなる
        let narrow = height(&mut engine, r"a \ b", "1.0em");
        let wide = height(&mut engine, r"a \ b", "2.0em");
        assert!((wide - narrow - 10.5).abs() < 1e-3, "{narrow} {wide}");
        // 1 行の式は変わらない
        let narrow = height(&mut engine, "a + b", "1.0em");
        let wide = height(&mut engine, "a + b", "2.0em");
        assert!((wide - narrow).abs() < f64::EPSILON, "{narrow} {wide}");
    }

    // 複数行の式の行の間隔が、同じ行間の文書の中の式と同じ（PDF と同じ見た目。03 §2.9・§3.6、#266）
    #[test]
    fn multiline_math_row_gap_matches_document() {
        /// 文字 `name` のベースラインの縦の位置。式の中の `a`・`b` は数学用の斜体の文字（U+1D44E・U+1D44F）になる。
        fn baseline_of(frame: &Frame, name: &str) -> f64 {
            fn find(frame: &Frame, offset: Point, name: &str) -> Option<f64> {
                frame.items().find_map(|(pos, item)| {
                    let at = offset + *pos;
                    match item {
                        FrameItem::Group(group) => find(&group.frame, at, name),
                        FrameItem::Text(text) if text.text == name => Some(at.y.to_pt()),
                        _ => None,
                    }
                })
            }
            find(frame, Point::zero(), name).unwrap()
        }
        let math = convert_math(r"a \ b", MathSyntax::Typst).unwrap();
        for leading in ["0.65em", "1.0em", "2.5em"] {
            let mut style = style();
            style.leading = leading.into();
            let source = math_document(
                &math,
                MathMode::Display,
                &style,
                &FontAvailability::default(),
            )
            .unwrap()
            .source;
            let frame = first_frame(&source);
            let in_engine = baseline_of(&frame, "\u{1D44F}") - baseline_of(&frame, "\u{1D44E}");
            // 2 行目が 1 行目より下にある
            assert!(in_engine > 0.0, "{leading}: {in_engine}");
            let document = first_frame(&format!(
                "#set text(font: \"XITS\", size: 10.5pt, lang: \"en\")\n\
                 #set par(leading: {leading})\n\
                 #show math.equation: set text(font: (\"XITS Math\", \"XITS\"))\nText\n\n{}",
                math.display_source()
            ));
            let in_document =
                baseline_of(&document, "\u{1D44F}") - baseline_of(&document, "\u{1D44E}");
            assert!(
                (in_engine - in_document).abs() < 1e-3,
                "{leading}: {in_engine} / {in_document}"
            );
        }
    }

    #[test]
    fn invalid_style_is_error() {
        for (size, leading) in [("11pt) #panic(", "1.0em"), ("11pt", "1em) #panic(")] {
            let mut request = typst("x", MathMode::Inline);
            request.style.size = size.into();
            request.style.leading = leading.into();
            assert!(
                matches!(
                    engine().render(&request),
                    Err(TepstError::InvalidDocument { .. })
                ),
                "{size:?} {leading:?}"
            );
        }
    }

    // 式に誤りがあっても、`style` の誤りを `Failed` より先に返す（03 §3.6・04 §3.2）
    #[test]
    fn invalid_style_is_error_even_if_math_is_invalid() {
        let mut engine = engine();
        // `#x` は convert_math の誤り、`alp` はコンパイルの誤り
        for src in ["#x", "alp"] {
            let mut request = typst(src, MathMode::Inline);
            assert!(matches!(
                engine.render(&request),
                Ok(MathRenderResult::Failed { .. })
            ));
            request.style.size = "11pt) #panic(".into();
            assert!(
                matches!(
                    engine.render(&request),
                    Err(TepstError::InvalidDocument { .. })
                ),
                "{src}"
            );
        }
    }

    #[test]
    fn empty_math_is_rendered() {
        let mut engine = engine();
        for mode in [MathMode::Inline, MathMode::Display] {
            let (width, ..) = rendered(&engine.render(&typst("  ", mode)).unwrap());
            assert!(width.abs() < f64::EPSILON, "{mode:?}");
        }
    }

    #[test]
    fn math_error_is_failed_with_utf16_range() {
        // " α + " は UTF-8 で 1 + 2 + 3 = 6 バイト、UTF-16 で 5 単位
        let result = engine()
            .render(&typst(" α + #x", MathMode::Inline))
            .unwrap();
        let diagnostics = failed(&result);
        assert_eq!(diagnostics.len(), 1);
        assert_eq!(diagnostics[0].severity, DiagnosticSeverity::Error);
        assert_eq!(diagnostics[0].range, Some(5..6));
    }

    #[test]
    fn compile_error_is_failed_with_range_in_src() {
        for mode in [MathMode::Inline, MathMode::Display] {
            let result = engine().render(&typst(" α + alp", mode)).unwrap();
            let diagnostics = failed(&result);
            assert_eq!(diagnostics[0].severity, DiagnosticSeverity::Error);
            assert!(diagnostics[0].message.contains("alp"), "{diagnostics:?}");
            assert_eq!(diagnostics[0].range, Some(5..8), "{mode:?}");
        }
        // 引数の誤りも本体の中を指す
        let result = engine()
            .render(&typst("frac(1)", MathMode::Inline))
            .unwrap();
        assert!(failed(&result)[0].range.is_some());
    }

    #[test]
    fn latex_math_is_rendered_and_errors_have_no_range() {
        let mut engine = engine();
        let _ = rendered(
            &engine
                .render(&request(
                    r"\frac{1}{2}",
                    MathSyntax::Latex,
                    MathMode::Inline,
                ))
                .unwrap(),
        );
        // `\foo{x}` は `foox` になり、未定義の名前としてコンパイルで失敗する
        let result = engine
            .render(&request(r"\foo{x}", MathSyntax::LatexGui, MathMode::Inline))
            .unwrap();
        assert_eq!(failed(&result)[0].range, None);
        let result = engine
            .render(&request(
                r"\newcommand{\a}{b}",
                MathSyntax::Latex,
                MathMode::Inline,
            ))
            .unwrap();
        assert_eq!(failed(&result)[0].range, None);
    }

    /// 文書の最初のページのフレーム。
    fn first_frame(source: &str) -> Frame {
        let mut world = TepstWorld::new(
            Arc::new(bundled_fonts()),
            Arc::new(MemoryAssetProvider::new()),
            Arc::new(MemoryPackageProvider::new()),
        );
        world.set_main_text(source);
        let document = typst::compile::<PagedDocument>(&world).output.unwrap();
        document.pages()[0].frame.clone()
    }

    /// 文字と位置（式の開始の印から）。
    fn glyphs(frame: &Frame) -> Vec<(String, f64, f64)> {
        fn collect(frame: &Frame, offset: Point, out: &mut Vec<(String, f64, f64)>) {
            for (pos, item) in frame.items() {
                let at = offset + *pos;
                match item {
                    FrameItem::Group(group) => collect(&group.frame, at, out),
                    FrameItem::Text(text) => {
                        out.push((text.text.to_string(), at.x.to_pt(), at.y.to_pt()));
                    }
                    _ => {}
                }
            }
        }
        let baseline = equation_start_y(frame, Abs::zero()).unwrap();
        let mut out = Vec::new();
        collect(frame, Point::with_y(-baseline), &mut out);
        out
    }

    /// フレームの中の描画（字形のインクと図形）の上端・下端（フレームの上端から。pt）と、描画の数。
    ///
    /// 字形は `TextItem::bbox`（フォントの各字形の外形 `glyf`/`CFF` の bounding box を文字の大きさに直したもの）、
    /// 図形（分数の線など）は `Shape::bbox`（線の太さを含む）を使う。画像は式に出てこないので見ない。
    fn ink_extent(frame: &Frame) -> (f64, f64, usize) {
        fn collect(frame: &Frame, offset: Point, out: &mut (f64, f64, usize)) {
            for (pos, item) in frame.items() {
                let at = offset + *pos;
                let rect = match item {
                    FrameItem::Group(group) => {
                        // 拡大・回転があると位置の足し算では済まない。この式には出てこない
                        assert!(group.transform.is_identity());
                        collect(&group.frame, at, out);
                        continue;
                    }
                    FrameItem::Text(text) => text.bbox(),
                    FrameItem::Shape(shape, _) => shape.bbox(true),
                    _ => continue,
                };
                // `TextItem::bbox` は y を反転した値で、`min.y` と `max.y` の大小が逆になる
                for y in [rect.min.y, rect.max.y] {
                    let y = (at.y + y).to_pt();
                    out.0 = out.0.min(y);
                    out.1 = out.1.max(y);
                }
                out.2 += 1;
            }
        }
        let mut out = (f64::INFINITY, f64::NEG_INFINITY, 0);
        collect(frame, Point::zero(), &mut out);
        out
    }

    /// 2 つの文字の並びが、同じ文字で、最初の文字からの横の位置とベースラインからの縦の位置が同じか
    /// （浮動小数点の誤差を除く）。
    fn same_layout(a: &[(String, f64, f64)], b: &[(String, f64, f64)]) -> bool {
        let (Some(a0), Some(b0)) = (a.first(), b.first()) else {
            return a.is_empty() && b.is_empty();
        };
        a.len() == b.len()
            && a.iter().zip(b).all(|(x, y)| {
                x.0 == y.0 && ((x.1 - a0.1) - (y.1 - b0.1)).abs() < 1e-3 && (x.2 - y.2).abs() < 1e-3
            })
    }

    // 式の上端・下端を外形に合わせても、式の中の配置（文字・"..." の段落）は文書の中と変わらず、
    // 上下の添字・ディセンダ・分数の線がページの上端・下端から出ない（tepst_convert::math_document の先頭の
    // show ルール）。
    //
    // 「出ない」は、字形のインク（フォントが持つ各字形の外形の bounding box）と図形の外形が、ページ
    // （フレーム）の縦の範囲に入ることで確かめる。外形の箱は実際の輪郭より大きいか等しいので、箱が収まれば
    // 輪郭も収まる。確かめないこと: 横の範囲（斜体のはみ出し）、SVG に書き出した後の切れ方（SVG の viewBox は
    // フレームの大きさで作るので、フレームに収まれば切れないと見なす）。
    #[test]
    fn inline_layout_matches_document_and_fits_page() {
        // 1 pt の 1/1000。フォントの単位を pt に直すときの丸めの誤差より十分大きく、字形 1 つの欠けより十分小さい
        const EPS: f64 = 1e-3;
        for src in [
            r#"frac("ab", 2) "cd" x"#,
            "sum_(i=0)^n x_i",
            "integral_0^1 f(x) dif x",
            // ディセンダ（y・j・g）と、上の添字の上の添字
            "y_j^(k^2) g",
        ] {
            let math = convert_math(src, MathSyntax::Typst).unwrap();
            let source = math_document(
                &math,
                MathMode::Inline,
                &style(),
                &FontAvailability::default(),
            )
            .unwrap()
            .source;
            let frame = first_frame(&source);
            let in_engine = glyphs(&frame);
            // 段落の中の式。前の文字（"Text "）を除いて比べる
            let in_document = glyphs(&first_frame(&format!(
                "#set text(font: \"XITS\", size: 10.5pt, lang: \"en\")\n\
                 #show math.equation: set text(font: (\"XITS Math\", \"XITS\"))\nText {}",
                math.inline_source()
            )));
            assert!(
                same_layout(&in_engine, &in_document[1..]),
                "{src}: {in_engine:?} / {in_document:?}"
            );
            // 描画（字形のインク・図形）がページの上端・下端の内側にある
            let (top, bottom, count) = ink_extent(&frame);
            assert!(count >= in_engine.len(), "{src}: {count}");
            let height = frame.height().to_pt();
            assert!(top >= -EPS, "{src}: 上端 {top} < 0");
            assert!(bottom <= height + EPS, "{src}: 下端 {bottom} > {height}");
        }

        // 対照: 式の上端・下端を外形に合わせる show ルールを外すと、この確かめ方で添字のはみ出しが見つかる
        let math = convert_math("sum_(i=0)^n x_i", MathSyntax::Typst).unwrap();
        let source = math_document(
            &math,
            MathMode::Inline,
            &style(),
            &FontAvailability::default(),
        )
        .unwrap()
        .source;
        let rule = "#show math.equation: set text(top-edge: \"bounds\", bottom-edge: \"bounds\")\n";
        assert!(source.contains(rule));
        let frame = first_frame(&source.replace(rule, ""));
        let (top, bottom, _) = ink_extent(&frame);
        assert!(
            top < -EPS || bottom > frame.height().to_pt() + EPS,
            "{top} {bottom} {:?}",
            frame.height()
        );
    }
}
