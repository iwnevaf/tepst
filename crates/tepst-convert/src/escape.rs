// 初版: Antigravity / Gemini 4 / 2026-10-30 (#21)

//! Typst のエスケープ処理（`docs/03_rust_engine.md` §2.1、`docs/08_testing.md` §2.1）。
//!
//! エスケープ処理はこのモジュールだけに集約する。モードごとに別の関数にする。
//!
//! - マークアップモードのテキスト: [`escape_markup_into`]
//! - 文字列リテラル（コードモードの `"..."`）: [`escape_string_into`]
//! - コードモードの識別子とリテラル: [`is_kebab_identifier`]・[`is_identifier`]・[`is_relative_length`]・
//!   [`is_absolute_length`]・[`is_language_code`]。
//!   識別子や数値リテラルはエスケープできないので、埋め込んでよい形かどうかを判定する。
//!
//! 数式モードはエスケープしない。ユーザーが書いた式をそのまま埋め込むので、`math` モジュールの
//! `convert_math` で埋め込んでよい形かどうかを検査する（03 §2.1）。

use std::fmt::Write;

/// Typst のキーワード。識別子として埋め込めない。
const KEYWORDS: &[&str] = &[
    "none", "auto", "true", "false", "not", "and", "or", "let", "set", "show", "context", "if",
    "else", "for", "in", "while", "break", "continue", "return", "import", "include", "as",
];

/// マークアップモードのテキストを、Typst で文字どおりに表示されるように `out` へ書き出す。
///
/// - 文脈によらず意味を持つ特殊文字（`\`, `#`, `$`, `*`, `_`, `` ` ``, `<`, `>`, `@`, `~`,
///   `[`, `]`, `"`, `'`）は無条件にバックスラッシュでエスケープする（`"` と `'` は Typst の
///   スマートクォート変換を防ぎ、入力の ASCII 引用符を保つためにエスケープする）。
/// - 行頭でのみ意味を持つ `+`（番号付きリスト）・`=`（見出し）は、先行文字が空白のみのときだけエスケープする。
/// - `-` は行頭（箇条書き）または後続が `-`・`?`・数字（ダッシュ `---` / `--`・ソフトハイフン `-?`・
///   マイナス記号 `-1`）のときだけエスケープし、`well-known` のような語中のハイフンはそのまま残す。
///   `-1` が記号になるのは Typst のトークンの先頭だけだが、その判定は Typst の字句解析に依存するので、
///   語中の `a-1` も含めて数字の前では常にエスケープする。
/// - `/` は行頭（用語リスト）または後続が `/`（行コメント `//`・自動リンク `://`）のときだけエスケープする
///   （ブロックコメント `/*`・`*/` は `*` が常にエスケープされるため `/` のエスケープは不要）。
/// - `.` は後続が `.`（省略記号 `...`）のとき、または行頭の数字列の直後かつ後続が空白・末尾（番号付きリスト
///   `1. `）のときだけ `\.` にエスケープする。
/// - `after_code` が真（直前に `#strong[..]` などの埋め込みの式がある）なら、先頭の `(`・`.`・`;` も
///   エスケープする。そのままでは式の続き（関数呼び出し・フィールドの参照）や、式を終える `;`
///   （出力から消える）として読まれるためである。
///   先頭の `[` は常にエスケープされるので、ここでは扱わない。
/// - 行頭・行末・連続する半角スペース、および制御文字（タブ `\t`・改行 `\n`・`\r` を含む `Cc`）と
///   Unicode 行・段落区切り（`\u{2028}`・`\u{2029}`）は `\u{...}` にエスケープする。全角空白（`\u{3000}`）は
///   Typst が畳まないためそのまま出力する。
pub(crate) fn escape_markup_into(text: &str, after_code: bool, out: &mut String) {
    out.reserve(text.len());

    for (idx, ch) in text.char_indices() {
        if idx == 0 && after_code && matches!(ch, '(' | '.' | ';') {
            out.push('\\');
            out.push(ch);
            continue;
        }
        let before = &text[..idx];
        let after = &text[idx + ch.len_utf8()..];
        let prev = before.chars().next_back();
        let next = after.chars().next();
        let is_at_line_start = before.bytes().all(|b| b == b' ');

        match ch {
            '\\' | '#' | '$' | '*' | '_' | '`' | '<' | '>' | '@' | '~' | '[' | ']' | '"' | '\'' => {
                out.push('\\');
                out.push(ch);
            }
            '+' | '=' => {
                if is_at_line_start {
                    out.push('\\');
                }
                out.push(ch);
            }
            '-' => {
                if is_at_line_start
                    || next.is_some_and(|n| matches!(n, '-' | '?') || n.is_numeric())
                {
                    out.push('\\');
                }
                out.push('-');
            }
            '/' => {
                if is_at_line_start || next == Some('/') {
                    out.push('\\');
                }
                out.push('/');
            }
            '.' => {
                let trimmed_before = before.trim_start_matches(' ');
                let is_numbered_list_dot = !trimmed_before.is_empty()
                    && trimmed_before.bytes().all(|b| b.is_ascii_digit())
                    && next.is_none_or(char::is_whitespace);
                if next == Some('.') || is_numbered_list_dot {
                    out.push_str("\\.");
                } else {
                    out.push('.');
                }
            }
            ' ' => {
                let prev_collapses_space = prev.is_some_and(|p| {
                    p == ' ' || p.is_control() || matches!(p, '\u{2028}' | '\u{2029}')
                });
                if before.is_empty() || after.is_empty() || prev_collapses_space {
                    out.push_str("\\u{20}");
                } else {
                    out.push(' ');
                }
            }
            c if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') => {
                let _ = write!(out, "\\u{{{:x}}}", u32::from(c));
            }
            c => {
                out.push(c);
            }
        }
    }
}

/// 文字列を Typst の文字列リテラルの中身（前後の `"` を除く）として `out` へ書き出す。
///
/// `\`・`"` と、改行・復帰・タブはそれぞれのエスケープにし、ほかの制御文字（`Cc`）と
/// Unicode 行・段落区切り（`\u{2028}`・`\u{2029}`）は `\u{...}` にする。それ以外の文字はそのまま出す。
pub(crate) fn escape_string_into(text: &str, out: &mut String) {
    out.reserve(text.len());
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str(r"\\"),
            '"' => out.push_str(r#"\""#),
            '\n' => out.push_str(r"\n"),
            '\r' => out.push_str(r"\r"),
            '\t' => out.push_str(r"\t"),
            c if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') => {
                let _ = write!(out, "\\u{{{:x}}}", u32::from(c));
            }
            c => out.push(c),
        }
    }
}

/// kebab-case の識別子（`theorem-box` など）で、Typst のキーワードでないかどうか。
///
/// プラグイン ID（10 §4）とプラグインの中でのノードの名前を `#ext.<plugin-id>.<node>(..)` に
/// 埋め込む前に検査する。英小文字で始まり、英小文字・数字の語を `-` 1 つでつないだ形だけを許す。
pub(crate) fn is_kebab_identifier(text: &str) -> bool {
    text.starts_with(|c: char| c.is_ascii_lowercase())
        && text.split('-').all(|word| {
            !word.is_empty()
                && word
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
        && !KEYWORDS.contains(&text)
}

/// 名前付き引数の名前（`key: value` の `key`）として、そのまま埋め込める識別子かどうか。
///
/// ASCII の英字か `_` で始まり、英数字・`_`・`-` が続き、`-` で終わらず、キーワードでも `_` だけでもないもの。
/// これに当たらない名前は、呼び出し側が辞書の展開（`..("key": value)`）で渡す。
pub(crate) fn is_identifier(text: &str) -> bool {
    text.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && !text.ends_with('-')
        && text != "_"
        && !KEYWORDS.contains(&text)
}

/// Typst の相対長（`relative`）の単位。
const RELATIVE_LENGTH_UNITS: &[&str] = &["%", "pt", "mm", "cm", "in", "em"];

/// 図の `width` などにそのまま埋め込める正の相対長（`"60%"`・`"100pt"`・`"12.5mm"` など）かどうか。
///
/// 整数の部分が 1 桁以上、任意の小数部分（`.` と 1 桁以上の数字）が続き、`%`・`pt`・`mm`・`cm`・`in`・`em` の
/// いずれかの単位で終わる正の数だけを許す（`0` のみの値は除く）。
pub(crate) fn is_relative_length(text: &str) -> bool {
    is_positive_number_with_unit(text, RELATIVE_LENGTH_UNITS)
}

/// Typst の絶対長（`length` のうち `em` を含まないもの）の単位。
const ABSOLUTE_LENGTH_UNITS: &[&str] = &["pt", "mm", "cm", "in"];

/// 文字の大きさ（`#set text(size: ..)`）にそのまま埋め込める正の絶対長（`"10.5pt"`・`"4mm"` など）かどうか。
///
/// 形は [`is_relative_length`] と同じで、単位は `pt`・`mm`・`cm`・`in` だけを許す。
pub(crate) fn is_absolute_length(text: &str) -> bool {
    is_positive_number_with_unit(text, ABSOLUTE_LENGTH_UNITS)
}

/// 余白（`#set page(margin: ..)`）にそのまま埋め込める 0 以上の相対長（`"20mm"`・`"0mm"`・`"10%"` など）かどうか。
///
/// 形と単位は [`is_relative_length`] と同じで、値が 0 のもの（`"0mm"` など）も許す。
pub(crate) fn is_non_negative_relative_length(text: &str) -> bool {
    is_number_with_unit(text, RELATIVE_LENGTH_UNITS, true)
}

/// Typst の長さ（`length`。絶対長と `em`）の単位。
const LENGTH_UNITS: &[&str] = &["pt", "mm", "cm", "in", "em"];

/// 行間（`#set par(leading: ..)`）にそのまま埋め込める 0 以上の長さ（`"1.0em"`・`"5pt"`・`"0em"` など）かどうか。
///
/// 形は [`is_relative_length`] と同じで、単位は `pt`・`mm`・`cm`・`in`・`em` だけを許し、値が 0 のものも許す。
pub(crate) fn is_non_negative_length(text: &str) -> bool {
    is_number_with_unit(text, LENGTH_UNITS, true)
}

/// 段落の字下げ（`h(..)`）にそのまま埋め込める正の長さ（`"1em"`・`"10.5pt"` など）かどうか。
///
/// 形は [`is_relative_length`] と同じで、単位は `pt`・`mm`・`cm`・`in`・`em` だけを許す（03 §2.9）。
pub(crate) fn is_positive_length(text: &str) -> bool {
    is_positive_number_with_unit(text, LENGTH_UNITS)
}

/// `units` のどれかで終わる、正の 10 進数（指数表記なし）かどうか。
fn is_positive_number_with_unit(text: &str, units: &[&str]) -> bool {
    is_number_with_unit(text, units, false)
}

/// `units` のどれかで終わる 10 進数（指数表記なし・符号なし）かどうか。`allow_zero` が偽なら 0 を除く。
fn is_number_with_unit(text: &str, units: &[&str], allow_zero: bool) -> bool {
    let Some(number) = units.iter().find_map(|unit| text.strip_suffix(unit)) else {
        return false;
    };
    let is_digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    let valid_form = match number.split_once('.') {
        None => is_digits(number),
        Some((integer, fraction)) => is_digits(integer) && is_digits(fraction),
    };
    valid_form
        && (allow_zero || number.bytes().any(|b| b.is_ascii_digit() && b != b'0'))
        && number.parse::<f64>().is_ok_and(f64::is_finite)
}

/// Typst の言語コード（`#set text(lang: ..)`）として使える値（2〜3 文字の ASCII の英字）かどうか。
///
/// Typst は、これ以外の値をコンパイルエラーにする（ISO 639-1/2/3 の形）。
pub(crate) fn is_language_code(text: &str) -> bool {
    (2..=3).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphabetic())
}

#[cfg(test)]
pub(crate) fn escape_markup(text: &str) -> String {
    let mut out = String::new();
    escape_markup_into(text, false, &mut out);
    out
}

#[cfg(test)]
fn escape_string(text: &str) -> String {
    let mut out = String::new();
    escape_string_into(text, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_plain_japanese_and_english_prose_unchanged() {
        assert_eq!(
            escape_markup("　こんにちは、Tepst。"),
            "　こんにちは、Tepst。"
        );
        assert_eq!(
            escape_markup("The well-known fox jumps over 1/2 of the lazy dog (1 + 1 = 2)."),
            "The well-known fox jumps over 1/2 of the lazy dog (1 + 1 = 2)."
        );
    }

    #[test]
    fn escapes_typst_markup_special_characters() {
        assert_eq!(
            escape_markup(r#"\ # $ * _ ` < > @ ~ [ ] " '"#),
            r#"\\ \# \$ \* \_ \` \< \> \@ \~ \[ \] \" \'"#
        );
        assert_eq!(escape_markup("= Heading"), r"\= Heading");
        assert_eq!(escape_markup("+ Item"), r"\+ Item");
        assert_eq!(escape_markup("- Item"), r"\- Item");
        assert_eq!(escape_markup("/ Term: desc"), r"\/ Term: desc");
    }

    #[test]
    fn escapes_dots_only_for_numbered_list_and_ellipsis() {
        assert_eq!(escape_markup("1. First item"), r"1\. First item");
        assert_eq!(escape_markup("1.0 is out."), "1.0 is out.");
        assert_eq!(escape_markup("Wait..."), r"Wait\.\..");
        assert_eq!(escape_markup("Version 1.0 is out."), "Version 1.0 is out.");
    }

    #[test]
    fn prevents_comments_and_autolinks_and_dashes() {
        assert_eq!(
            escape_markup("// comment /* block */"),
            r"\// comment /\* block \*/"
        );
        assert_eq!(escape_markup("https://typst.app"), r"https:\//typst.app");
        assert_eq!(escape_markup("-- and --- and -?"), r"\-- and \-\-- and \-?");
    }

    #[test]
    fn prevents_minus_sign_shorthand_before_digits() {
        assert_eq!(escape_markup("x -1"), r"x \-1");
        assert_eq!(escape_markup("気温 -5℃"), r"気温 \-5℃");
        assert_eq!(escape_markup("--1"), r"\-\-1");
        assert_eq!(escape_markup("x -１"), r"x \-１");
    }

    #[test]
    fn escapes_leading_trailing_consecutive_spaces_and_control_chars() {
        assert_eq!(escape_markup(" leading"), r"\u{20}leading");
        assert_eq!(escape_markup("trailing "), r"trailing\u{20}");
        assert_eq!(escape_markup("a  b"), r"a \u{20}b");
        assert_eq!(escape_markup("a\tb"), r"a\u{9}b");
        assert_eq!(escape_markup("line1\n\nline2"), r"line1\u{a}\u{a}line2");
    }

    #[test]
    fn escapes_parenthesis_and_dot_only_right_after_code() {
        let after_code = |text: &str| {
            let mut out = String::new();
            escape_markup_into(text, true, &mut out);
            out
        };
        assert_eq!(after_code("(a)"), r"\(a)");
        assert_eq!(after_code(".b"), r"\.b");
        assert_eq!(after_code("..."), r"\.\..");
        assert_eq!(after_code("[c]"), r"\[c\]");
        assert_eq!(after_code(";d"), r"\;d");
        assert_eq!(after_code("d(e)."), "d(e).");
        assert_eq!(escape_markup("(a).b;"), "(a).b;");
    }

    #[test]
    fn escapes_string_literals() {
        assert_eq!(escape_string("plain テキスト"), "plain テキスト");
        assert_eq!(escape_string(r#"a"b\c"#), r#"a\"b\\c"#);
        assert_eq!(escape_string("1\n2\r3\t4"), r"1\n2\r3\t4");
        assert_eq!(escape_string("\0\u{7f}\u{2028}"), r"\u{0}\u{7f}\u{2028}");
        // 文字列リテラルの中ではマークアップの記号に意味が無い
        assert_eq!(escape_string("#$*_[]//"), "#$*_[]//");
    }

    #[test]
    fn accepts_only_kebab_case_identifiers() {
        for ok in ["theorem-box", "chem", "a1", "qr-code-2"] {
            assert!(is_kebab_identifier(ok), "{ok}");
        }
        for ng in [
            "", "Theorem", "1a", "-a", "a-", "a--b", "a_b", "a.b", "a b", "a)", "数式", "none",
            "if",
        ] {
            assert!(!is_kebab_identifier(ng), "{ng}");
        }
    }

    #[test]
    fn accepts_only_plain_identifiers_for_argument_names() {
        for ok in ["zeta", "camelCase", "snake_case", "kebab-case", "_x", "a1"] {
            assert!(is_identifier(ok), "{ok}");
        }
        for ng in [
            "", "_", "1a", "a-", "a b", "a.b", "a:b", "é", "auto", "true",
        ] {
            assert!(!is_identifier(ng), "{ng}");
        }
    }

    #[test]
    fn accepts_only_positive_relative_lengths() {
        for ok in [
            "60%", "100%", "0.5%", "10.5pt", "25mm", "3cm", "1.25in", "2em",
        ] {
            assert!(is_relative_length(ok), "{ok}");
        }
        for ng in [
            "",
            "60",
            "%",
            "0%",
            "0.0pt",
            "-10%",
            "+10%",
            ".5em",
            "5.em",
            "1..2em",
            "1e2%",
            "60% + 10pt",
            "60%) #panic()",
            "60px",
            "auto",
        ] {
            assert!(!is_relative_length(ng), "{ng}");
        }
    }

    #[test]
    fn accepts_only_positive_absolute_lengths() {
        for ok in ["10.5pt", "11pt", "4mm", "0.5cm", "0.2in"] {
            assert!(is_absolute_length(ok), "{ok}");
        }
        for ng in [
            "", "11", "0pt", "-1pt", "1em", "60%", "1e2pt", "11pt)", "11 pt",
        ] {
            assert!(!is_absolute_length(ng), "{ng}");
        }
    }

    #[test]
    fn accepts_non_negative_lengths_for_margin_and_leading() {
        for ok in ["0mm", "0.0%", "20mm", "1.5em", "10%"] {
            assert!(is_non_negative_relative_length(ok), "{ok}");
        }
        for ok in ["0em", "0pt", "1.0em", "5pt", "2.5mm"] {
            assert!(is_non_negative_length(ok), "{ok}");
        }
        for ng in [
            "", "mm", "-1mm", "1e3mm", ".5mm", "1.mm", "20 mm", "20mm)", "1fr",
        ] {
            assert!(!is_non_negative_relative_length(ng), "{ng}");
            assert!(!is_non_negative_length(ng), "{ng}");
        }
        // 行間は相対長（`%`）を取らない
        assert!(!is_non_negative_length("10%"));
    }

    #[test]
    fn accepts_only_language_codes() {
        for ok in ["ja", "en", "deu"] {
            assert!(is_language_code(ok), "{ok}");
        }
        for ng in ["", "j", "japa", "ja-JP", "j1", "\"ja\"", "日本"] {
            assert!(!is_language_code(ng), "{ng}");
        }
    }
}
