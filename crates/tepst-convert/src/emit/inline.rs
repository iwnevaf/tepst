// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#106)

//! インラインの出力。
//!
//! マークは `*..*`・`_.._` のマークアップではなく、関数の呼び出し（`#strong[..]` など）で出す。
//! マークアップの `*`・`_` は語の途中で効かないことがあり、和文の中で使えないためである。

use tepst_model::{InlineNode, MathSyntax, TepstError, TextMark};

use super::{Context, Emit, invalid, unsupported};
use crate::ast::{Call, Expr, Markup};
use crate::warning::ConvertWarningKind;

impl Emit for [InlineNode] {
    /// インラインを並べる。隣り合うテキストのうち、マークの組が同じものは 1 つにまとめる。
    ///
    /// まとめないと、ノードの境界の空白や `1.` のような並びを、エスケープが正しく判定できない。
    ///
    /// 別行数式の直後のテキストの先頭の 1 字が句読点（`settings.math.trailingPunctuation`）なら、その字を式の
    /// 本体の末尾へ移す（03 §2.7、ADR-0011）。移す字のマークは外す。
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        let mut run: Option<(Vec<TextMark>, String)> = None;
        // 直前の別行数式に先頭の 1 字を移したテキストか
        let mut moved_first = false;
        for (index, node) in self.iter().enumerate() {
            match node {
                InlineNode::Text { text, marks } => {
                    let text = if std::mem::take(&mut moved_first) {
                        let mut chars = text.chars();
                        chars.next();
                        chars.as_str()
                    } else {
                        text.as_str()
                    };
                    if text.is_empty() {
                        continue;
                    }
                    let marks = normalized(marks);
                    match &mut run {
                        Some((run_marks, run_text)) if *run_marks == marks => {
                            run_text.push_str(text);
                        }
                        _ => {
                            flush(run.take(), out);
                            run = Some((marks, text.to_owned()));
                        }
                    }
                }
                InlineNode::Math {
                    id,
                    display: true,
                    syntax,
                    src,
                } => {
                    flush(run.take(), out);
                    let trailing = match self.get(index + 1) {
                        Some(InlineNode::Text { text, .. }) => text
                            .chars()
                            .next()
                            .filter(|c| cx.is_trailing_punctuation(*c)),
                        _ => None,
                    };
                    moved_first = emit_math(cx, id, true, *syntax, src, trailing, out);
                }
                _ => {
                    flush(run.take(), out);
                    node.emit(cx, out)?;
                }
            }
        }
        flush(run.take(), out);
        Ok(())
    }
}

/// 数式を出す。`trailing` は本体の末尾に移す句読点で、移したら真を返す。
///
/// 式の書き方に誤りがある（`convert_math` が誤りを返す）か、句読点を足すと字句が壊れるときは移さない
/// （ADR-0011 の決定 7）。実行時の検査（03 §2.1）で落ちた式も、枠にして句読点は外に残す。
fn emit_math(
    cx: &mut Context<'_>,
    id: &str,
    display: bool,
    syntax: MathSyntax,
    src: &str,
    trailing: Option<char>,
    out: &mut Vec<Markup>,
) -> bool {
    let result = crate::convert_math(src, syntax).and_then(|math| {
        let (math, moved) = match trailing.and_then(|mark| math.with_trailing(mark)) {
            Some(appended) => (appended, true),
            None => (math, false),
        };
        cx.check_math(&math, display).map(|()| (math, moved))
    });
    match result {
        Ok((math, moved)) => {
            out.push(Markup::Equation {
                math,
                block: display,
            });
            moved
        }
        Err(error) => {
            out.push(if display {
                unsupported::math_error_block(src)
            } else {
                unsupported::math_error_inline(src)
            });
            cx.warn(ConvertWarningKind::InvalidMath {
                error,
                math_id: id.to_owned(),
                src: src.to_owned(),
            });
            false
        }
    }
}

impl Emit for InlineNode {
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        match self {
            Self::Text { text, marks } => {
                if !text.is_empty() {
                    flush(Some((normalized(marks), text.clone())), out);
                }
            }
            Self::Math {
                id,
                display,
                syntax,
                src,
            } => {
                emit_math(cx, id, *display, *syntax, src, None, out);
            }
            Self::HardBreak => out.push(Markup::Embed(Expr::Call(Call::new("linebreak")))),
            Self::Footnote { content } => {
                let mut body = Vec::new();
                content.emit(cx, &mut body)?;
                out.push(Markup::Embed(Expr::Call(
                    Call::new("footnote").content(body),
                )));
            }
            Self::Link { url, children } => {
                // Typst は空の URL をエラーにする
                if url.is_empty() {
                    // 扱いは #166 で決定待ち
                    return Err(invalid(format!("リンクの url が空です{}", cx.location())));
                }
                let mut link = Call::new("link").arg(Expr::Str(url.clone()));
                let mut body = Vec::new();
                children.emit(cx, &mut body)?;
                // 表示する文字列がソフトハイフンで終わるリンクが段落の末尾にあるか、
                // リンクの末尾で行が折れると、typst-pdf 0.15.1 が内部エラーで PDF を出力できない（#168）。
                // 後ろに語結合子を足すと出力できる。語結合子は幅が無く、見た目は変わらない
                let shown_ends_with_soft_hyphen = if body.is_empty() {
                    ends_with_soft_hyphen(url)
                } else {
                    last_text_ends_with_soft_hyphen(children)
                };
                if shown_ends_with_soft_hyphen {
                    if body.is_empty() {
                        // Typst が URL を表示するときと同じく、`mailto:`・`tel:` を除く
                        let shown = ["mailto:", "tel:"]
                            .iter()
                            .find_map(|prefix| url.strip_prefix(prefix))
                            .unwrap_or(url);
                        body.push(Markup::Text(shown.to_owned()));
                    }
                    body.push(Markup::Text(WORD_JOINER.to_owned()));
                }
                // 中身が無ければ、Typst は URL を表示する
                if !body.is_empty() {
                    link = link.content(body);
                }
                out.push(Markup::Embed(Expr::Call(link)));
            }
            Self::PluginInline(plugin) => plugin.emit(cx, out)?,
            Self::Unknown(value) => unsupported::emit_unknown_inline(value, cx, out),
        }
        Ok(())
    }
}

/// ソフトハイフン（U+00AD）。
const SOFT_HYPHEN: char = '\u{ad}';

/// 語結合子（U+2060）。幅が無く、前後で改行させない。
const WORD_JOINER: &str = "\u{2060}";

/// 末尾の空白を除くとソフトハイフンで終わるか。Typst は段落の末尾の空白を組まない。
fn ends_with_soft_hyphen(text: &str) -> bool {
    text.trim_end().ends_with(SOFT_HYPHEN)
}

/// インラインの並びの最後のテキストがソフトハイフンで終わるか。
///
/// 空白だけのテキストは飛ばして前を見る。最後がテキスト以外（脚注・改行など）なら偽。
/// 入れ子のリンクは、そのリンクを出力するときに語結合子を足す。
fn last_text_ends_with_soft_hyphen(children: &[InlineNode]) -> bool {
    for node in children.iter().rev() {
        let InlineNode::Text { text, .. } = node else {
            return false;
        };
        if !text.trim_end().is_empty() {
            return ends_with_soft_hyphen(text);
        }
    }
    false
}

/// マークを正規形の順（05 §4.2）に並べ、重複を除く。
fn normalized(marks: &[TextMark]) -> Vec<TextMark> {
    let mut marks = marks.to_vec();
    marks.sort_unstable();
    marks.dedup();
    marks
}

/// まとめたテキストを出す。
///
/// `code` はいちばん内側の `#raw(..)` にし、ほかのマークはその外側を正規形の順に包む
/// （`bold` が最も外側）。`code` と組み合わせたマークも効く（太字の等幅など）。
fn flush(run: Option<(Vec<TextMark>, String)>, out: &mut Vec<Markup>) {
    let Some((marks, text)) = run else {
        return;
    };
    let mut markup = if marks.contains(&TextMark::Code) {
        Markup::Embed(Expr::Call(Call::new("raw").arg(Expr::Str(text))))
    } else {
        Markup::Text(text)
    };
    for mark in marks.iter().rev() {
        let function = match mark {
            TextMark::Bold => "strong",
            TextMark::Italic => "emph",
            TextMark::Underline => "underline",
            TextMark::Strike => "strike",
            TextMark::Code => continue,
        };
        markup = Markup::Embed(Expr::Call(Call::new(function).content(vec![markup])));
    }
    out.push(markup);
}
