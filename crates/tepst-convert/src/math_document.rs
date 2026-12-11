// 初版: Claude Code / claude-opus-5-5 / 2026-11-10 (#126)

//! 数式 1 つだけの最小の文書（`docs/03_rust_engine.md` §3.6）。
//!
//! 本文の数式の表示（`MathEngine`）が、[`convert_math`](crate::convert_math) を通した式を、この文書にしてから
//! コンパイルする。ページの大きさを式に合わせ、`MathStyle` の項目を `#set text(..)`・`#set par(..)` で効かせる。

use tepst_model::{MathMode, MathStyle, TepstError};

use crate::escape::{is_absolute_length, is_language_code, is_non_negative_length};
use crate::math::TypstMath;
use crate::preamble::{FontAvailability, font_argument_into, math_font_rule_into, resolve_fonts};

/// 文書の先頭。ページを式の大きさに合わせる。
///
/// Typst は、インラインの式の高さを文字の上端・下端（`top-edge`・`bottom-edge`。既定は `cap-height`・`baseline`）に
/// 合わせ、はみ出しを行間の 7 割まで許す（typst-layout 0.15.1 の `layout_equation_inline`）。そのままでは
/// `$sum_(i=0)^n x_i$` の添字がページの外に出て、SVG で切れる。そこで、式そのものの上端・下端は中身の外形
/// （`bounds`）にし、式の中の文字（`"..."`・`\text` など。段落として組む）には既定の値を戻して、式の中の配置を
/// 変えない（配置が文書の中と同じことは `tepst-render` のテストで確かめる）。
const PREAMBLE: &str = "#set page(width: auto, height: auto, margin: 0pt, fill: none)\n\
#show math.equation: set text(top-edge: \"bounds\", bottom-edge: \"bounds\")\n\
#show text: set text(top-edge: \"cap-height\", bottom-edge: \"baseline\")\n";

/// ディスプレイの式の本体の後ろに置く印。式の最後の行のベースライン（文書で式の直後の句読点が並ぶ位置。03 §2.7）に
/// 幅の無い開始の印（タグ）として置かれ、描画にも大きさにも影響しない。`tepst-render` がこの縦の位置を
/// `baselinePt` にする（03 §3.6。#638）。式の本体は `#` を使えない（`convert_math`）ので、本体の中の要素と紛れない。
pub const DISPLAY_BASELINE_MARKER: &str = "#metadata(none)";

/// [`math_document`] の結果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MathDocument {
    /// 文書の Typst ソース。
    pub source: String,
    /// `source` の中で式の本体（[`TypstMath::as_str`]）が始まるバイト位置。コンパイルの誤りの位置を本体の中の
    /// 位置に直すのに使う。本体を埋め込まないとき（中身の無いディスプレイの式）は `None`。
    pub body_start: Option<usize>,
}

/// 式 1 つだけの文書を作る。
///
/// ページは余白を 0、幅と高さを `auto` にして式の大きさに合わせ、背景を透明にする。ディスプレイの式は、本体の後ろに
/// [`DISPLAY_BASELINE_MARKER`] を置く。`style` は
/// `#set text(font: .., size: .., lang: ..)` と `#set par(leading: ..)` にする。`font` が空なら `font` を指定しない。
/// `leading` は文書のプリアンブル（03 §2.9）と同じく `par(leading:)` に出し、複数行の式の行の間隔を PDF と
/// そろえる（typst-layout 0.15.1 の `math/run.rs` が `par.leading` を使う。#266）。
/// フォントの並びと数式のフォントの規則は、文書のプリアンブル（03 §2.9）と同じ形にする。`fonts`
/// （[`referenced_fonts`](crate::referenced_fonts) の名前のうち和文フォントであるものと無いもの）によって、
/// 和文の文字を和文フォントで組み、無いフォントを既定のフォントで補う。警告は返さない（03 §3.6）。
///
/// # Errors
///
/// `style` が [`check_math_style`] の検査を通らないときは `TepstError::InvalidDocument` を返す。
pub fn math_document(
    math: &TypstMath,
    mode: MathMode,
    style: &MathStyle,
    fonts: &FontAvailability,
) -> Result<MathDocument, TepstError> {
    check_math_style(style)?;

    let mut source = String::from(PREAMBLE);
    source.push_str("#set text(");
    let text_fonts = resolve_fonts(&style.font, fonts);
    font_argument_into(&text_fonts, fonts, &mut source);
    source.push_str("size: ");
    source.push_str(&style.size);
    source.push_str(", lang: \"");
    source.push_str(&style.lang);
    source.push_str("\")\n#set par(leading: ");
    source.push_str(&style.leading);
    source.push_str(")\n");
    math_font_rule_into(&text_fonts, fonts, &mut source);

    let (equation, open) = match mode {
        MathMode::Inline => (math.inline_source(), Some(1)),
        MathMode::Display => {
            let equation = math.display_source();
            // 中身の無い式は `$ "" $` になり、本体も印も埋め込まない
            let body = equation
                .strip_prefix("$ ")
                .and_then(|rest| rest.strip_suffix(" $"))
                .filter(|body| *body == math.as_str());
            match body {
                Some(body) => (format!("$ {body} {DISPLAY_BASELINE_MARKER} $"), Some(2)),
                None => (equation, None),
            }
        }
    };
    let body_start = open.map(|open| source.len() + open);
    source.push_str(&equation);
    source.push('\n');
    Ok(MathDocument { source, body_start })
}

/// 数式の書式（`MathStyle`）を検査する。
///
/// [`math_document`] が式を埋め込む前に呼ぶ。式の変換（[`convert_math`](crate::convert_math)）より先に
/// 呼べるように分けてあり、式に誤りがあっても `style` の誤りを先に返せる（03 §3.6）。
///
/// # Errors
///
/// `style.size` が正の絶対長（`pt`・`mm`・`cm`・`in`）でないか、`style.lang` が 2〜3 文字の英字でないか、
/// `style.leading` が 0 以上の長さ（`pt`・`mm`・`cm`・`in`・`em`）でないときは `TepstError::InvalidDocument` を
/// 返す。どれも文書の設定（05 §2）から来る値で、Typst のコードに埋め込む前に検査する（`size`・`leading` は
/// 任意のコードの注入を防ぐため、`lang` は Typst がコンパイルエラーにして式の誤りと区別できなくなるため）。
/// 検査の関数は、文書のプリアンブル（03 §2.9）の `settings.text` の検査と同じものを使う。
pub fn check_math_style(style: &MathStyle) -> Result<(), TepstError> {
    if !is_absolute_length(&style.size) {
        return Err(invalid_style(&format!(
            "文字の大きさ {:?} は使えません",
            style.size
        )));
    }
    if !is_language_code(&style.lang) {
        return Err(invalid_style(&format!(
            "言語 {:?} は使えません",
            style.lang
        )));
    }
    if !is_non_negative_length(&style.leading) {
        return Err(invalid_style(&format!(
            "行間 {:?} は使えません",
            style.leading
        )));
    }
    Ok(())
}

fn invalid_style(message: &str) -> TepstError {
    TepstError::InvalidDocument {
        message: format!("数式の書式（文書の設定）が正しくありません: {message}"),
    }
}

#[cfg(test)]
mod tests {
    use tepst_model::MathSyntax;

    use std::collections::BTreeSet;

    use super::*;
    use crate::convert_math;
    use crate::preamble::MATH_FONT;

    fn style() -> MathStyle {
        MathStyle {
            font: vec!["Libertinus Serif".into(), "New \"CM\"".into()],
            size: "10.5pt".into(),
            lang: "ja".into(),
            leading: "1.0em".into(),
        }
    }

    #[test]
    fn builds_inline_and_display_documents() {
        let math = convert_math("  x^2 ", MathSyntax::Typst).unwrap();
        let inline = math_document(
            &math,
            MathMode::Inline,
            &style(),
            &FontAvailability::default(),
        )
        .unwrap();
        assert_eq!(
            inline.source,
            format!(
                "{PREAMBLE}#set text(font: (\"Libertinus Serif\", \"New \\\"CM\\\"\"), size: 10.5pt, lang: \"ja\")\n\
                 #set par(leading: 1.0em)\n\
                 #show math.equation: set text(font: (\"{MATH_FONT}\", \"Libertinus Serif\", \"New \\\"CM\\\"\"))\n\
                 $x^2$\n"
            )
        );
        let start = inline.body_start.unwrap();
        assert_eq!(&inline.source[start..start + 3], "x^2");

        let display = math_document(
            &math,
            MathMode::Display,
            &style(),
            &FontAvailability::default(),
        )
        .unwrap();
        assert!(
            display
                .source
                .ends_with(&format!("\n$ x^2 {DISPLAY_BASELINE_MARKER} $\n"))
        );
        let start = display.body_start.unwrap();
        assert_eq!(&display.source[start..start + 3], "x^2");
    }

    #[test]
    fn blank_display_math_has_no_body_position() {
        let math = convert_math(" ", MathSyntax::Typst).unwrap();
        let display = math_document(
            &math,
            MathMode::Display,
            &style(),
            &FontAvailability::default(),
        )
        .unwrap();
        assert!(display.source.ends_with("\n$ \"\" $\n"));
        assert_eq!(display.body_start, None);
        // インラインの空の式は `$$` で、本体（空）の位置はある
        let inline = math_document(
            &math,
            MathMode::Inline,
            &style(),
            &FontAvailability::default(),
        )
        .unwrap();
        assert!(inline.source.ends_with("\n$$\n"));
        assert!(inline.body_start.is_some());
    }

    #[test]
    fn omits_font_when_empty() {
        let math = convert_math("x", MathSyntax::Typst).unwrap();
        let mut style = style();
        style.font.clear();
        let document = math_document(
            &math,
            MathMode::Inline,
            &style,
            &FontAvailability::default(),
        )
        .unwrap();
        assert!(
            document
                .source
                .contains("#set text(size: 10.5pt, lang: \"ja\")\n#set par(leading: 1.0em)\n")
        );
    }

    // 無いフォントは除き、既定のフォントで補う。数式のフォントが無ければ、Typst の組み込みの規則に任せる（#122）
    #[test]
    fn replaces_missing_fonts_with_default_fonts() {
        let math = convert_math("x", MathSyntax::Typst).unwrap();
        let fonts = FontAvailability {
            cjk: BTreeSet::new(),
            missing: ["Libertinus Serif".to_owned(), MATH_FONT.to_owned()].into(),
        };
        let document = math_document(&math, MathMode::Inline, &style(), &fonts).unwrap();
        assert!(document.source.contains(
            "#set text(font: (\"New \\\"CM\\\"\", \"XITS\", \"Noto Serif JP\"), size: 10.5pt, lang: \"ja\")\n#set par(leading: 1.0em)\n$x$\n"
        ));
    }

    // 和文フォントがあれば、文書のプリアンブルと同じく和文の文字を和文フォントで組む（#107）
    #[test]
    fn gives_cjk_characters_to_cjk_fonts() {
        let math = convert_math("x", MathSyntax::Typst).unwrap();
        let mut style = style();
        style.font = vec!["XITS".into(), "Noto Serif JP".into()];
        let fonts = FontAvailability {
            cjk: ["Noto Serif JP".to_owned()].into(),
            missing: BTreeSet::new(),
        };
        let document = math_document(&math, MathMode::Inline, &style, &fonts).unwrap();
        let mut text_fonts = String::new();
        font_argument_into(&style.font, &fonts, &mut text_fonts);
        let mut math_rule = String::new();
        math_font_rule_into(&style.font, &fonts, &mut math_rule);
        assert!(document.source.contains(&format!(
            "#set text({text_fonts}size: 10.5pt, lang: \"ja\")\n#set par(leading: 1.0em)\n{math_rule}$x$\n"
        )));
        assert!(math_rule.contains("covers: regex("));
    }

    // 行間は `em` も `0em` も使える（文書の `settings.text.leading` と同じ。#266）
    #[test]
    fn emits_leading_as_par_leading() {
        let math = convert_math("x", MathSyntax::Typst).unwrap();
        for leading in ["0em", "2.5em", "5pt", "3mm"] {
            let mut style = style();
            style.leading = leading.into();
            let document = math_document(
                &math,
                MathMode::Display,
                &style,
                &FontAvailability::default(),
            )
            .unwrap();
            assert!(
                document
                    .source
                    .contains(&format!("\n#set par(leading: {leading})\n")),
                "{}",
                document.source
            );
        }
    }

    #[test]
    fn rejects_invalid_size_lang_and_leading() {
        let math = convert_math("x", MathSyntax::Typst).unwrap();
        for (size, lang, leading) in [
            ("11pt) #panic(", "ja", "1.0em"),
            ("1em", "ja", "1.0em"),
            ("", "ja", "1.0em"),
            ("11pt", "ja\")", "1.0em"),
            ("11pt", "ja-JP", "1.0em"),
            ("11pt", "ja", "1em) #panic("),
            ("11pt", "ja", "-1em"),
            ("11pt", "ja", "10%"),
            ("11pt", "ja", ""),
        ] {
            let style = MathStyle {
                font: vec![],
                size: size.into(),
                lang: lang.into(),
                leading: leading.into(),
            };
            assert!(
                matches!(
                    math_document(
                        &math,
                        MathMode::Inline,
                        &style,
                        &FontAvailability::default()
                    ),
                    Err(TepstError::InvalidDocument { .. })
                ),
                "{size:?} {lang:?} {leading:?}"
            );
        }
    }
}
