// 初版: Claude Code / Opus 5.5 / 2026-11-18 (#107)

//! 文書設定（05 §2 の `settings`）のプリアンブル（`docs/03_rust_engine.md` §2.9）。
//!
//! テンプレート（`template/<名前>.typ`）の後に、ページ・文字・段落・見出しの `#set` ルールを出す。
//! 設定の値は Typst のコードに埋め込む前にすべて検査し、文字列は文字列リテラルのエスケープを通す。

use std::collections::BTreeSet;
use std::fmt::Write as _;

use tepst_model::{DEFAULT_TEXT_FONTS, DocumentSettings, PageOrientation, TepstError};

use crate::escape::{
    escape_string_into, is_absolute_length, is_language_code, is_non_negative_length,
    is_non_negative_relative_length, is_positive_length,
};
use crate::warning::{ConvertWarning, ConvertWarningKind};

/// 既定のテンプレート（`settings.template` が `default` のとき）。
const DEFAULT_TEMPLATE: &str = include_str!("template/default.typ");

/// 既定のテンプレートの名前。
const DEFAULT_TEMPLATE_NAME: &str = "default";

/// 数式のフォント（Q-05。iwnevaf 決定 / 2026-11-02 / 会話、#5）。同梱フォントの XITS Math の Regular である。
///
/// Typst の組み込みの規則（`math.equation` の `text.font` は `New Computer Modern Math`）の代わりに書く
/// （[`math_font_rule_into`]）。
pub const MATH_FONT: &str = "XITS Math";

/// 数式のフォント（[`MATH_FONT`]）が無く、和文フォントがあるときに書く数式のフォント。Typst の組み込みの
/// 数式のフォントで、和文フォントも無いときに規則を出さずに Typst に任せるのと同じ見た目にする。
const TYPST_MATH_FONT: &str = "New Computer Modern Math";

/// 文書が使うフォントのうち、和文フォントであるものと、無いもの（03 §2.9・§3.3）。
///
/// フォントを持つ呼び出し側（`tepst-render`）が、[`referenced_fonts`] の名前について決める。名前は書かれたまま
/// 入れる。既定値（どちらも空）は、すべてのフォントがあり、和文フォントは無いとみなす。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FontAvailability {
    /// 和文フォント。ここにあるフォントには、和文の文字だけを先に受け持たせる。欧文フォントが「の」などの
    /// 字形を持っていても、和文の文字が欧文フォントで組まれないようにするため（#107）。
    pub cjk: BTreeSet<String>,
    /// 無いフォント。本文のフォントの並びから除き、既定のフォントで補う（03 §3.3）。
    pub missing: BTreeSet<String>,
}

/// `fonts`（`settings.text.font` など）から作る文書が書きうるフォントの名前（重複なし）。
///
/// `fonts`、既定のフォント（[`DEFAULT_TEXT_FONTS`]）、数式のフォント（[`MATH_FONT`]）の順。呼び出し側は、
/// この名前について [`FontAvailability`] を決める。
#[must_use]
pub fn referenced_fonts(fonts: &[String]) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let candidates = fonts
        .iter()
        .map(String::as_str)
        .chain(DEFAULT_TEXT_FONTS.iter().copied())
        .chain([MATH_FONT]);
    for name in candidates {
        if !names.iter().any(|known| known == name) {
            names.push(name.to_owned());
        }
    }
    names
}

/// 和文の文字（和文フォントだけから取る文字）の正規表現（Typst の文字列リテラルの中身）。
///
/// CJK の記号と句読点・かな・CJK の互換文字・統合漢字・全角と半角の形。欧文フォント（XITS など）が
/// 「の」などの字形を持っていても、和文フォントから取るようにする（#107、03 §3.3）。
/// `※`・`○`・`→` など欧文でも使う記号は入れない（欧文の文書の見た目を変えないため）。
const CJK_PATTERN: &str = "[\\u{3000}-\\u{30FF}\\u{31F0}-\\u{33FF}\\u{3400}-\\u{9FFF}\\u{F900}-\\u{FAFF}\\u{FE30}-\\u{FE4F}\\u{FF00}-\\u{FFEF}\\u{20000}-\\u{3FFFF}]";

/// ページの段数の上限。Typst は巨大な段数（`1e8` など）で止まらなくなるので、それより前に誤りにする。
/// 表の列数の上限（03 §2.6）と同じ値にする。
const MAX_PAGE_COLUMNS: u32 = 1000;

/// Typst 0.15.1 の用紙の名前（typst-library の `layout/page.rs` の `papers!`）。
///
/// Typst は大文字と小文字を区別するので、そのままの形だけを許す。Typst の一覧と合うことは `tepst-render` の
/// テストで確かめる。
pub const PAPER_NAMES: &[&str] = &[
    "a0",
    "a1",
    "a2",
    "a3",
    "a4",
    "a5",
    "a6",
    "a7",
    "a8",
    "a9",
    "a10",
    "a11",
    "iso-b1",
    "iso-b2",
    "iso-b3",
    "iso-b4",
    "iso-b5",
    "iso-b6",
    "iso-b7",
    "iso-b8",
    "iso-c3",
    "iso-c4",
    "iso-c5",
    "iso-c6",
    "iso-c7",
    "iso-c8",
    "din-d3",
    "din-d4",
    "din-d5",
    "din-d6",
    "din-d7",
    "din-d8",
    "sis-g5",
    "sis-e5",
    "ansi-a",
    "ansi-b",
    "ansi-c",
    "ansi-d",
    "ansi-e",
    "arch-a",
    "arch-b",
    "arch-c",
    "arch-d",
    "arch-e1",
    "arch-e",
    "jis-b0",
    "jis-b1",
    "jis-b2",
    "jis-b3",
    "jis-b4",
    "jis-b5",
    "jis-b6",
    "jis-b7",
    "jis-b8",
    "jis-b9",
    "jis-b10",
    "jis-b11",
    "sac-d0",
    "sac-d1",
    "sac-d2",
    "sac-d3",
    "sac-d4",
    "sac-d5",
    "sac-d6",
    "iso-id-1",
    "iso-id-2",
    "iso-id-3",
    "asia-f4",
    "jp-shiroku-ban-4",
    "jp-shiroku-ban-5",
    "jp-shiroku-ban-6",
    "jp-kiku-4",
    "jp-kiku-5",
    "jp-business-card",
    "cn-business-card",
    "eu-business-card",
    "fr-tellière",
    "fr-couronne-écriture",
    "fr-couronne-édition",
    "fr-raisin",
    "fr-carré",
    "fr-jésus",
    "uk-brief",
    "uk-draft",
    "uk-foolscap",
    "uk-quarto",
    "uk-crown",
    "uk-book-a",
    "uk-book-b",
    "us-letter",
    "us-legal",
    "us-tabloid",
    "us-executive",
    "us-foolscap-folio",
    "us-statement",
    "us-ledger",
    "us-oficio",
    "us-gov-letter",
    "us-gov-legal",
    "us-business-card",
    "us-digest",
    "us-trade",
    "newspaper-compact",
    "newspaper-berliner",
    "newspaper-broadsheet",
    "presentation-16-9",
    "presentation-4-3",
];

/// Typst 0.15.1 の番号の形式で、数を表す文字（codex 0.3.0 の `NamedNumeralSystem` の shorthand）。
///
/// 番号の形式は、このどれかを 1 つ以上含まなければならない（含まないと Typst が `invalid numbering pattern` の
/// エラーにする）。Typst と合うことは `tepst-render` のテストで確かめる。
pub const NUMBERING_SYMBOLS: &[char] = &[
    '1', '①', '⓵', 'a', 'A', 'i', 'I', 'α', 'Α', 'ա', 'Ա', 'א', '一', '壹', 'あ', 'い', 'ア', 'イ',
    'ㄱ', '가', '١', 'أ', '۱', '१', '༡', '১', 'ক', '*',
];

/// 文書設定のプリアンブル（末尾は改行）を作る。
///
/// `fonts` は文書が使うフォントのうち和文フォントであるものと無いもの（[`ConvertOptions::fonts`](crate::ConvertOptions)）。
/// 無いフォントは本文のフォントの並びから除いて既定のフォントで補い、`warnings` に入れる（03 §3.3）。
///
/// # Errors
///
/// 設定の値が使えないときは `TepstError::InvalidDocument` を返す（03 §2.9）。
pub(crate) fn preamble(
    settings: &DocumentSettings,
    fonts: &FontAvailability,
    warnings: &mut Vec<ConvertWarning>,
) -> Result<String, TepstError> {
    check_settings(settings)?;

    let mut out = String::new();
    if settings.template != DEFAULT_TEMPLATE_NAME {
        warnings.push(ConvertWarning {
            kind: ConvertWarningKind::UnknownTemplate {
                name: settings.template.clone(),
            },
            block_id: None,
        });
    }
    push_template(DEFAULT_TEMPLATE, &mut out);

    let page = &settings.page;
    out.push_str("#set page(paper: ");
    push_string(&page.paper, &mut out);
    let flipped = page.orientation == PageOrientation::Landscape;
    let margin = &page.margin;
    let _ = writeln!(
        out,
        ", flipped: {flipped}, margin: (top: {}, bottom: {}, left: {}, right: {}), columns: {})",
        margin.top, margin.bottom, margin.left, margin.right, page.columns
    );

    let text = &settings.text;
    for name in missing_fonts(&text.font, fonts) {
        warnings.push(ConvertWarning {
            kind: ConvertWarningKind::MissingFont {
                name: name.to_owned(),
            },
            block_id: None,
        });
    }
    let text_fonts = resolve_fonts(&text.font, fonts);
    out.push_str("#set text(");
    font_argument_into(&text_fonts, fonts, &mut out);
    let _ = write!(out, "size: {}, lang: ", text.size);
    push_string(&text.lang, &mut out);
    out.push_str(")\n");
    math_font_rule_into(&text_fonts, fonts, &mut out);

    let _ = writeln!(
        out,
        "#set par(leading: {}, justify: {})",
        text.leading, text.justify
    );

    // 表題は中央揃えにする。両端揃えのままだと、折り返した行が行幅いっぱいに広がる（03 §2.9）
    out.push_str("#show title: set align(center)\n#show title: set par(justify: false)\n");

    out.push_str("#set heading(numbering: ");
    match &settings.heading.numbering {
        Some(numbering) => push_string(numbering, &mut out),
        None => out.push_str("none"),
    }
    out.push_str(")\n");

    // 字下げは各段落に手動で入れる（`first-line-indent` は使わない。03 §2.9、ADR-0011 の決定 6）
    if let Some(indent) = &text.first_line_indent {
        let _ = writeln!(
            out,
            "#let {PARAGRAPH_FUNCTION}(body) = {{ h({indent}); body }}"
        );
    }
    Ok(out)
}

/// テンプレートを書き出す。先頭のコメントの行（ファイルの説明）は出さない。中身があれば改行で終える。
fn push_template(template: &str, out: &mut String) {
    let mut rest = template;
    while rest.starts_with("//") {
        rest = rest.split_once('\n').map_or("", |(_, rest)| rest);
    }
    out.push_str(rest);
    if !rest.is_empty() && !rest.ends_with('\n') {
        out.push('\n');
    }
}

/// 設定の値を検査する。どれも Typst のコードに埋め込む値で、外れると任意のコードの注入か、文書全体の
/// コンパイルエラーになる。
fn check_settings(settings: &DocumentSettings) -> Result<(), TepstError> {
    let page = &settings.page;
    if !PAPER_NAMES.contains(&page.paper.as_str()) {
        return Err(invalid("page.paper", &page.paper));
    }
    let margin = &page.margin;
    for (key, value) in [
        ("page.margin.top", &margin.top),
        ("page.margin.bottom", &margin.bottom),
        ("page.margin.left", &margin.left),
        ("page.margin.right", &margin.right),
    ] {
        if !is_non_negative_relative_length(value) {
            return Err(invalid(key, value));
        }
    }
    if page.columns.get() > MAX_PAGE_COLUMNS {
        return Err(invalid("page.columns", &page.columns.to_string()));
    }
    let text = &settings.text;
    if text.font.is_empty() {
        return Err(invalid("text.font", "[]"));
    }
    if !is_absolute_length(&text.size) {
        return Err(invalid("text.size", &text.size));
    }
    if !is_language_code(&text.lang) {
        return Err(invalid("text.lang", &text.lang));
    }
    if !is_non_negative_length(&text.leading) {
        return Err(invalid("text.leading", &text.leading));
    }
    if let Some(indent) = &text.first_line_indent
        && !is_positive_length(indent)
    {
        return Err(invalid("text.firstLineIndent", indent));
    }
    if let Some(numbering) = &settings.heading.numbering
        && !numbering.chars().any(|c| NUMBERING_SYMBOLS.contains(&c))
    {
        return Err(invalid("heading.numbering", numbering));
    }
    let punctuation = &settings.math.trailing_punctuation;
    for (index, mark) in punctuation.iter().enumerate() {
        if !TRAILING_PUNCTUATION.contains(&mark.as_str()) || punctuation[..index].contains(mark) {
            return Err(invalid("math.trailingPunctuation", mark));
        }
    }
    Ok(())
}

/// `settings.math.trailingPunctuation` に書ける文字（ADR-0011 の決定 5）。
pub(crate) const TRAILING_PUNCTUATION: &[&str] = &[",", ".", ";", ":", "，", "．", "、", "。"];

/// 段落の字下げの関数の名前（03 §2.9。ADR-0011）。プリアンブルで定義し、予約する。
pub(crate) const PARAGRAPH_FUNCTION: &str = "tepst-par";

fn invalid(key: &str, value: &str) -> TepstError {
    TepstError::InvalidDocument {
        message: format!("文書の設定 settings.{key} の値 {value:?} は使えません"),
    }
}

/// 式を単体で組むときに式の前に置く、フォントの規則（末尾は改行）。
///
/// 文書の実行時のエラーの分離（03 §2.1）で、式を 1 つずつ組んで検査するときに使う。文書のプリアンブルと同じ
/// フォントの並びと数式のフォントの規則にする。数式のフォントが無い world（同梱フォントだけの world には Typst の
/// 組み込みの数式のフォントが無い）でも、文書と同じく組めるようにするため。
#[must_use]
pub fn font_rules(fonts: &[String], availability: &FontAvailability) -> String {
    let text_fonts = resolve_fonts(fonts, availability);
    let mut out = String::from("#set text(");
    font_argument_into(&text_fonts, availability, &mut out);
    out.push_str(
        ")
",
    );
    math_font_rule_into(&text_fonts, availability, &mut out);
    out
}

/// `fonts` のうち無いもので、警告にするもの（`fonts` の順、重複なし）。
///
/// 既定のフォント（[`DEFAULT_TEXT_FONTS`]）は警告にしない。既定のフォントが無いのは、文書の指定の誤りではなく
/// 実行環境の都合（同梱フォントを受け取るまでの Web 版。#123）で、ユーザーが直せないためである。そのときも並びから
/// 除いて、あるフォント（無ければ Typst の既定のフォント）で組む（[`resolve_fonts`]）。デスクトップでは、同梱
/// フォントの読み込みが既定のフォントの欠けを誤りにする（`tepst-native` の `load_fonts`）。
pub(crate) fn missing_fonts<'a>(
    fonts: &'a [String],
    availability: &FontAvailability,
) -> Vec<&'a str> {
    let mut missing: Vec<&str> = Vec::new();
    for font in fonts {
        if availability.missing.contains(font)
            && !DEFAULT_TEXT_FONTS.contains(&font.as_str())
            && !missing.contains(&font.as_str())
        {
            missing.push(font);
        }
    }
    missing
}

/// 本文のフォントの並び。`fonts` から無いフォントを除き、除いたものがあれば、既定のフォント
/// （[`DEFAULT_TEXT_FONTS`]）のうち、あって、まだ並びに無いものを後ろに足す（03 §3.3）。
///
/// 既定のフォントも無ければ空になる。そのときは `font` を指定せず、Typst の既定のフォントで組む。
pub(crate) fn resolve_fonts(fonts: &[String], availability: &FontAvailability) -> Vec<String> {
    let mut resolved: Vec<String> = fonts
        .iter()
        .filter(|font| !availability.missing.contains(*font))
        .cloned()
        .collect();
    if resolved.len() < fonts.len() {
        for font in DEFAULT_TEXT_FONTS {
            if !availability.missing.contains(*font) && !resolved.iter().any(|name| name == font) {
                resolved.push((*font).to_owned());
            }
        }
    }
    resolved
}

/// `#set text(..)` の引数 `font: <並び>, ` を書き出す。`fonts` が空なら何も書かない（Typst は空の並びを
/// エラーにする）。
///
/// 和文フォントがあれば、先頭に和文の文字だけを受け持つ形（`(name: .., covers: regex(..))`）を足す。
/// その後に `fonts` をそのままの順に並べる。
pub(crate) fn font_argument_into(
    fonts: &[String],
    availability: &FontAvailability,
    out: &mut String,
) {
    if fonts.is_empty() {
        return;
    }
    let mut items = cjk_items(fonts, &availability.cjk);
    items.extend(fonts.iter().map(|font| quoted(font)));
    out.push_str("font: ");
    push_array(&items, out);
    out.push_str(", ");
}

/// 数式のフォントの規則（`#show math.equation: set text(font: ..)`。末尾は改行）を書き出す。
///
/// 並びは、和文フォントの形、数式のフォント（[`MATH_FONT`]）、`fonts`（本文のフォントの並び）の順。数式の
/// フォントに `covers` を付けると、Typst が基底のフォントとして使わない（#107 の調査）ので、和文フォントの方に
/// 付ける。数式のフォントが無いときは、和文フォントも無ければ規則を出さずに Typst の組み込みの規則に任せ、
/// 和文フォントがあれば数式のフォントの代わりに Typst の組み込みの数式のフォントを書く。
pub(crate) fn math_font_rule_into(
    fonts: &[String],
    availability: &FontAvailability,
    out: &mut String,
) {
    let has_cjk = fonts.iter().any(|font| availability.cjk.contains(font));
    let has_math_font = !availability.missing.contains(MATH_FONT);
    if !has_cjk && !has_math_font {
        return;
    }
    let mut items = cjk_items(fonts, &availability.cjk);
    items.push(quoted(if has_math_font {
        MATH_FONT
    } else {
        TYPST_MATH_FONT
    }));
    items.extend(fonts.iter().map(|font| quoted(font)));
    out.push_str("#show math.equation: set text(font: ");
    push_array(&items, out);
    out.push_str(")\n");
}

/// `fonts` のうち和文フォントであるものを、和文の文字だけを受け持つ形にする（`fonts` の順）。
fn cjk_items(fonts: &[String], cjk_fonts: &BTreeSet<String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    fonts
        .iter()
        .filter(|font| cjk_fonts.contains(*font) && seen.insert(font.as_str()))
        .map(|font| format!("(name: {}, covers: regex(\"{CJK_PATTERN}\"))", quoted(font)))
        .collect()
}

fn quoted(text: &str) -> String {
    let mut out = String::new();
    push_string(text, &mut out);
    out
}

/// 文字列リテラル（`"..."`）を書き出す。
fn push_string(text: &str, out: &mut String) {
    out.push('"');
    escape_string_into(text, out);
    out.push('"');
}

/// 配列を書き出す。要素が 1 つなら `(a,)` にする（`(a)` は配列にならない）。
fn push_array(items: &[String], out: &mut String) {
    out.push('(');
    out.push_str(&items.join(", "));
    if items.len() == 1 {
        out.push(',');
    }
    out.push(')');
}

#[cfg(test)]
mod tests {
    use tepst_model::HeadingSettings;

    use super::*;

    fn settings() -> DocumentSettings {
        DocumentSettings::default()
    }

    fn names(names: &[&str]) -> BTreeSet<String> {
        names.iter().map(|font| (*font).to_owned()).collect()
    }

    fn build(settings: &DocumentSettings, cjk: &[&str]) -> (String, Vec<ConvertWarning>) {
        build_with(settings, cjk, &[])
    }

    fn build_with(
        settings: &DocumentSettings,
        cjk: &[&str],
        missing: &[&str],
    ) -> (String, Vec<ConvertWarning>) {
        let fonts = FontAvailability {
            cjk: names(cjk),
            missing: names(missing),
        };
        let mut warnings = Vec::new();
        let out = preamble(settings, &fonts, &mut warnings).unwrap();
        (out, warnings)
    }

    fn assert_no_syntax_errors(source: &str) {
        let root = typst_syntax::parse(source);
        let (errors, _) = root.errors_and_warnings();
        assert!(errors.is_empty(), "{errors:?}\n{source}");
    }

    #[test]
    fn writes_every_setting() {
        let (out, warnings) = build(&settings(), &[]);
        assert_eq!(
            out,
            "#set page(paper: \"a4\", flipped: false, margin: (top: 25mm, bottom: 25mm, left: 20mm, right: 20mm), columns: 1)\n\
             #set text(font: (\"XITS\", \"Noto Serif JP\"), size: 10.5pt, lang: \"ja\")\n\
             #show math.equation: set text(font: (\"XITS Math\", \"XITS\", \"Noto Serif JP\"))\n\
             #set par(leading: 1.0em, justify: true)\n\
             #show title: set align(center)\n\
             #show title: set par(justify: false)\n\
             #set heading(numbering: \"1.1\")\n"
        );
        assert_eq!(warnings, []);
        assert_no_syntax_errors(&out);
    }

    #[test]
    fn writes_landscape_columns_and_no_numbering() {
        let mut settings = settings();
        settings.page.paper = "a5".into();
        settings.page.orientation = PageOrientation::Landscape;
        settings.page.columns = 2.try_into().unwrap();
        settings.page.margin.top = "0mm".into();
        settings.text.font = vec!["A".into(), "B \"x\"".into()];
        settings.text.justify = false;
        settings.heading = HeadingSettings { numbering: None };
        let (out, _) = build(&settings, &[]);
        assert!(out.contains(
            "#set page(paper: \"a5\", flipped: true, margin: (top: 0mm, bottom: 25mm, left: 20mm, right: 20mm), columns: 2)\n"
        ));
        assert!(out.contains("#set text(font: (\"A\", \"B \\\"x\\\"\"), size:"));
        assert!(out.contains("justify: false)\n"));
        assert!(out.ends_with("#set heading(numbering: none)\n"));
        assert!(out.contains(
            "#show math.equation: set text(font: (\"XITS Math\", \"A\", \"B \\\"x\\\"\"))\n"
        ));
        assert_no_syntax_errors(&out);
    }

    // 和文フォントが、和文の文字を本文と数式の両方で受け持つ（#107）
    #[test]
    fn gives_cjk_characters_to_cjk_fonts() {
        let mut settings = settings();
        settings.text.font = vec!["XITS".into(), "Noto Serif JP".into()];
        let (out, _) = build(&settings, &["Noto Serif JP"]);
        let cjk = format!("(name: \"Noto Serif JP\", covers: regex(\"{CJK_PATTERN}\"))");
        assert!(out.contains(&format!(
            "#set text(font: ({cjk}, \"XITS\", \"Noto Serif JP\"), size:"
        )));
        assert!(out.contains(&format!(
            "#show math.equation: set text(font: ({cjk}, \"{MATH_FONT}\", \"XITS\", \"Noto Serif JP\"))\n"
        )));
        assert_no_syntax_errors(&out);
    }

    #[test]
    fn referenced_fonts_include_default_and_math_fonts() {
        assert_eq!(
            referenced_fonts(&["A".into(), "XITS".into(), "A".into()]),
            ["A", "XITS", "Noto Serif JP", "XITS Math"]
        );
    }

    // 無いフォントは除き、既定のフォントで補って警告にする（03 §3.3。#122）
    #[test]
    fn replaces_missing_fonts_with_default_fonts() {
        let mut settings = settings();
        settings.text.font = vec![
            "Libertinus Serif".into(),
            "Noto Serif JP".into(),
            "Libertinus Serif".into(),
        ];
        let (out, warnings) = build_with(&settings, &["Noto Serif JP"], &["Libertinus Serif"]);
        let cjk = format!("(name: \"Noto Serif JP\", covers: regex(\"{CJK_PATTERN}\"))");
        assert!(out.contains(&format!(
            "#set text(font: ({cjk}, \"Noto Serif JP\", \"XITS\"), size:"
        )));
        assert!(!out.contains("Libertinus"));
        assert_eq!(
            warnings,
            vec![ConvertWarning {
                kind: ConvertWarningKind::MissingFont {
                    name: "Libertinus Serif".into()
                },
                block_id: None,
            }]
        );
        assert_no_syntax_errors(&out);

        // すべてのフォントが無い（既定のフォントも無い）ときは、`font` を指定せず Typst の既定に任せる。
        // 数式のフォントも無ければ、数式の規則を出さない
        let (out, warnings) = build_with(
            &settings,
            &[],
            &["Libertinus Serif", "Noto Serif JP", "XITS", MATH_FONT],
        );
        assert!(out.contains("#set text(size: 10.5pt, lang: \"ja\")\n"));
        assert!(!out.contains("math.equation"));
        // 警告は既定のフォントでない Libertinus Serif だけ
        assert_eq!(warnings.len(), 1);
        assert_no_syntax_errors(&out);
    }

    // 既定のフォントが無い（同梱フォントを受け取るまでの Web 版。#123）だけなら、警告を出さずに Typst の既定で組む
    #[test]
    fn missing_default_fonts_are_not_warned() {
        let (out, warnings) = build_with(&settings(), &[], &["XITS", "Noto Serif JP", MATH_FONT]);
        assert!(out.contains(
            "#set text(size: 10.5pt, lang: \"ja\")
"
        ));
        assert!(!out.contains("math.equation"));
        assert_eq!(warnings, []);
        assert_no_syntax_errors(&out);
    }

    // 数式のフォントが無くても、和文フォントがあれば、Typst の組み込みの数式のフォントで和文の規則を出す
    #[test]
    fn uses_typst_math_font_when_math_font_is_missing() {
        let mut settings = settings();
        settings.text.font = vec!["Noto Serif JP".into()];
        let (out, _) = build_with(&settings, &["Noto Serif JP"], &[MATH_FONT]);
        assert!(out.contains(&format!(
            "#show math.equation: set text(font: ((name: \"Noto Serif JP\", covers: regex(\"{CJK_PATTERN}\")), \"{TYPST_MATH_FONT}\", \"Noto Serif JP\"))\n"
        )));
    }

    #[test]
    fn falls_back_to_default_template_with_warning() {
        let mut settings = settings();
        settings.template = "report".into();
        let (out, warnings) = build(&settings, &[]);
        assert!(out.starts_with("#set page("));
        assert_eq!(
            warnings,
            vec![ConvertWarning {
                kind: ConvertWarningKind::UnknownTemplate {
                    name: "report".into()
                },
                block_id: None,
            }]
        );
    }

    #[test]
    fn omits_leading_comments_of_template() {
        let mut out = String::new();
        push_template("// 説明\n// 2 行目\n#set text(fill: red)", &mut out);
        assert_eq!(out, "#set text(fill: red)\n");
        let mut out = String::new();
        push_template(DEFAULT_TEMPLATE, &mut out);
        assert_eq!(out, "");
    }

    // 設定から Typst のコードを注入できない。使えない値は誤りにする
    #[test]
    fn rejects_invalid_values() {
        type Change = Box<dyn Fn(&mut DocumentSettings)>;
        let cases: Vec<(&str, Change)> = vec![
            ("paper", Box::new(|s| s.page.paper = "b99".into())),
            ("paper case", Box::new(|s| s.page.paper = "A4".into())),
            (
                "paper code",
                Box::new(|s| s.page.paper = "a4\") #panic(\"".into()),
            ),
            (
                "margin",
                Box::new(|s| s.page.margin.left = "1cm) #panic(".into()),
            ),
            (
                "margin neg",
                Box::new(|s| s.page.margin.right = "-1cm".into()),
            ),
            (
                "columns",
                Box::new(|s| s.page.columns = 1001.try_into().unwrap()),
            ),
            ("font", Box::new(|s| s.text.font.clear())),
            ("size", Box::new(|s| s.text.size = "big".into())),
            ("size em", Box::new(|s| s.text.size = "1em".into())),
            ("lang", Box::new(|s| s.text.lang = "ja-JP".into())),
            ("leading", Box::new(|s| s.text.leading = "10%".into())),
            (
                "numbering",
                Box::new(|s| s.heading.numbering = Some("x.y".into())),
            ),
            (
                "indent zero",
                Box::new(|s| s.text.first_line_indent = Some("0em".into())),
            ),
            (
                "indent percent",
                Box::new(|s| s.text.first_line_indent = Some("10%".into())),
            ),
            (
                "indent code",
                Box::new(|s| s.text.first_line_indent = Some("1em); panic(".into())),
            ),
            (
                "punctuation unknown",
                Box::new(|s| s.math.trailing_punctuation = vec!["!".into()]),
            ),
            (
                "punctuation two chars",
                Box::new(|s| s.math.trailing_punctuation = vec![",.".into()]),
            ),
            (
                "punctuation duplicate",
                Box::new(|s| s.math.trailing_punctuation = vec![",".into(), ",".into()]),
            ),
        ];
        for (name, change) in cases {
            let mut settings = settings();
            change(&mut settings);
            let result = preamble(&settings, &FontAvailability::default(), &mut Vec::new());
            assert!(
                matches!(result, Err(TepstError::InvalidDocument { .. })),
                "{name}"
            );
        }
    }

    #[test]
    fn accepts_edge_values() {
        let mut settings = settings();
        settings.page.columns = MAX_PAGE_COLUMNS.try_into().unwrap();
        settings.text.leading = "0em".into();
        settings.heading.numbering = Some("第一章".into());
        settings.page.paper = "fr-jésus".into();
        settings.math.trailing_punctuation = TRAILING_PUNCTUATION
            .iter()
            .map(|mark| (*mark).to_owned())
            .collect();
        let (out, _) = build(&settings, &[]);
        assert_no_syntax_errors(&out);
        settings.math.trailing_punctuation.clear();
        build(&settings, &[]);
    }

    #[test]
    fn defines_paragraph_function_only_with_first_line_indent() {
        let (out, _) = build(&settings(), &[]);
        assert!(!out.contains(PARAGRAPH_FUNCTION), "{out}");
        let mut settings = settings();
        settings.text.first_line_indent = Some("1.5em".into());
        let (out, _) = build(&settings, &[]);
        assert!(
            out.ends_with("#let tepst-par(body) = { h(1.5em); body }\n"),
            "{out}"
        );
        assert_no_syntax_errors(&out);
    }
}
