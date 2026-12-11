// 初版: Claude Code / Opus 5.5 / 2026-11-30 (#241)

//! `RawTypst` のブロックの検査（`docs/03_rust_engine.md` §2.5）。
//!
//! `RawTypst` の `src` はそのまま Typst のソースに埋め込む。`src` の中で開いたまま閉じていないブロックコメント・
//! 文字列・raw・数式は、字句解析の状態をブロックの外まで持ち越し、後ろのブロックの出力（変換が書いた Typst の
//! ソース）を中身として飲み込む。ブロックコメントは閉じなくても誤りにならないので、後ろのブロックが黙って
//! 消える（#241）。文字列・raw・数式は、後ろの出力の中の `"`・`` ` ``・`$` で閉じることがあり、そのときは
//! 後ろのブロックが崩れるか、誤りが後ろのブロックを指す。
//!
//! そのような `src` を変換の前に見つけ、ブロックを「`RawTypst` のエラー」の枠にして警告にする。括弧（`#[`・
//! `#box[`・`#(` など）は検査しない。変換が書く出力は括弧の対応が取れているので、開いた括弧を閉じられるのは
//! 後ろの `RawTypst` のブロックだけである。複数のブロックにまたがる書き方（`#block[` と `]` の間に段落を置く）
//! として使えるうえ、内容のブロック（`[`）を閉じなければ Typst がそのブロックを指す誤りを出す（`#(`・`#{` では、
//! 後ろのブロックの出力がコードとして読まれ、後ろのブロックを指す誤りも出る）。
//!
//! 検査はブロックごとに、`src` をマークアップの先頭として行う。前の `RawTypst` がコードのモードを開いたままに
//! した後ろの `RawTypst`（`#{` → `let s = "abc` → `}`）の、コードの中の閉じない文字列は見逃す（03 §2.5）。

use std::ops::Range;

use typst_syntax::{LinkedNode, Side, SyntaxKind};

use crate::ast::needs_trailing_newline;

/// `RawTypst` のブロックの誤り。
///
/// メッセージ（`Display`）は開発者向けの診断である（10 §1.2）。
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error(
    "Typst のソースの{kind}が閉じていません。後ろのブロックを隠さないように、このブロックはソースを組まずに、枠の中に表示します"
)]
pub struct RawTypstError {
    /// 誤りの種類。
    pub kind: RawTypstErrorKind,
    /// 閉じていないものの開きの記号（`/*`・`"`・`` ` ``・`$`）の、`src` の中の UTF-8 のバイト範囲。
    pub range: Range<usize>,
}

/// `RawTypst` のブロックの誤りの種類。どれも、`src` の中で開いたものが `src` の中で閉じていない。
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum RawTypstErrorKind {
    /// ブロックコメント（`/* ..`）。
    #[error("ブロックコメント（/*）")]
    UnclosedComment,
    /// 文字列（`#"..`）。
    #[error("文字列（\"）")]
    UnclosedString,
    /// raw（`` `.. ``・```` ```.. ````）。
    #[error("raw（`）")]
    UnclosedRaw,
    /// 数式（`$..`）。
    #[error("数式（$）")]
    UnclosedEquation,
}

/// 開いたものの中に入ったかを確かめるために、`src` の後ろに置く文字。
const PROBE: &str = "x";

/// `RawTypst` の `src` が、ブロックコメント・文字列・raw・数式を開いたまま終わっていないか検査する。
///
/// 変換が出すのと同じく `src` の後ろに改行を足し（`src` が改行で終わらなければ）、さらに 1 字を置いて
/// マークアップとして構文解析する。その字を含むものを内側から外側へたどり、ブロックコメント・文字列・raw・
/// 数式の中にあれば、その最も内側のものを誤りにする。括弧（内容のブロック・コードのブロック・引数など）の中に
/// あるだけなら通す（モジュールの説明）。
///
/// # Errors
///
/// 閉じていないものがあれば [`RawTypstError`] を返す。
pub(crate) fn check_raw_typst(src: &str) -> Result<(), RawTypstError> {
    let mut probed = String::with_capacity(src.len() + 1 + PROBE.len());
    probed.push_str(src);
    if needs_trailing_newline(src) {
        probed.push('\n');
    }
    let probe = probed.len();
    probed.push_str(PROBE);

    let root = typst_syntax::parse(&probed);
    let root = LinkedNode::new(&root);
    let mut node = root.leaf_at(probe, Side::After);
    while let Some(current) = node {
        if let Some(error) = unclosed(&current) {
            return Err(error);
        }
        node = current.parent().cloned();
    }
    Ok(())
}

/// `node` が、後ろの字を飲み込んだブロックコメント・文字列・raw・数式なら、その誤り。
fn unclosed(node: &LinkedNode<'_>) -> Option<RawTypstError> {
    let start = node.offset();
    let text = node.get().leaf_text();
    let (kind, opener) = match node.kind() {
        SyntaxKind::BlockComment => (RawTypstErrorKind::UnclosedComment, "/*".len()),
        SyntaxKind::Equation => (RawTypstErrorKind::UnclosedEquation, "$".len()),
        // 閉じない文字列・raw は、開きの記号からソースの末尾までの誤りの字句になる（typst-syntax の字句解析）
        SyntaxKind::Error if text.starts_with('"') => (RawTypstErrorKind::UnclosedString, 1),
        SyntaxKind::Error if text.starts_with('`') => (
            RawTypstErrorKind::UnclosedRaw,
            text.chars().take_while(|&c| c == '`').count(),
        ),
        _ => return None,
    };
    Some(RawTypstError {
        kind,
        range: start..start + opener,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn error(src: &str) -> Option<(RawTypstErrorKind, Range<usize>)> {
        check_raw_typst(src)
            .err()
            .map(|error| (error.kind, error.range))
    }

    #[test]
    fn finds_unclosed_comment_string_raw_and_equation() {
        use RawTypstErrorKind::{UnclosedComment, UnclosedEquation, UnclosedRaw, UnclosedString};
        let cases: &[(&str, RawTypstErrorKind, Range<usize>)] = &[
            ("/* open", UnclosedComment, 0..2),
            ("a\n/* open\n", UnclosedComment, 2..4),
            // 入れ子のコメントは、外側が閉じていない
            ("/* a /* b */", UnclosedComment, 0..2),
            ("#let x = 1 /* c", UnclosedComment, 11..13),
            // コードのブロックの中のコメント
            ("#{ 1 /* c", UnclosedComment, 5..7),
            ("#\"abc", UnclosedString, 1..2),
            // 末尾の `\` は、足した改行をエスケープする
            ("#\"abc\\", UnclosedString, 1..2),
            ("#raw(\"", UnclosedString, 5..6),
            ("`abc", UnclosedRaw, 0..1),
            ("```abc", UnclosedRaw, 0..3),
            ("```", UnclosedRaw, 0..3),
            ("$x", UnclosedEquation, 0..1),
            ("a $ x", UnclosedEquation, 2..3),
            // 最も内側のものを指す
            ("$ \"x", UnclosedString, 2..3),
            ("$ x /* c", UnclosedComment, 4..6),
            ("#[ $x", UnclosedEquation, 3..4),
            // マルチバイトの字の後ろでも、バイトの位置
            ("😀/*", UnclosedComment, 4..6),
        ];
        for (src, kind, range) in cases {
            assert_eq!(error(src), Some((*kind, range.clone())), "{src:?}");
        }
    }

    #[test]
    fn passes_closed_and_bracket_only_sources() {
        let cases = [
            "",
            "abc",
            "/* c */",
            "/* a /* b */ */",
            "// line comment",
            "#\"abc\"",
            "`abc`",
            "``",
            "```rust\nfn main() {}\n```",
            "$x$",
            "$ x $",
            "#let x = 1\n",
            "a \\",
            // 括弧は検査しない（複数のブロックにまたがる書き方。後ろの RawTypst で閉じる）
            "#[",
            "#block(fill: gray)[",
            "]",
            "#{",
            "#(",
            "*bold",
            "_emph",
            // 閉じていないものに当たらない誤りは、Typst のコンパイルエラーにする
            "x */",
            "<lab",
            "#unknown_fn()",
            "\"smart quote",
            // 改行で終わる `src` には改行を足さない
            "/* c */\n",
        ];
        for src in cases {
            assert_eq!(error(src), None, "{src:?}");
        }
    }
}
