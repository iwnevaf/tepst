// 初版: Antigravity / Gemini 4 / 2026-10-30 (#21)

//! 出力用の中間 Typst AST（`docs/03_rust_engine.md` §2.1）。
//!
//! 文書 AST から直接文字列を組み立てず、モードを型で表した中間 AST を挟んでから、文字列と
//! ソースマップをまとめて出力する。マークアップモードは [`Markup`]、コードモードは [`Expr`] で表し、
//! モードの切り替え（`#` による式の埋め込み、`[..]` によるマークアップの埋め込み）は型の入れ子で表す。
//! 数式モードは [`Markup::Equation`] で表す。中身は `convert_math` が検査した [`TypstMath`] だけを持たせる。
//!
//! エスケープは印字（[`print`]）のときに `escape` モジュールの関数で行う。AST には生の文字列を持たせる。

use std::borrow::Cow;
use std::fmt::Write as _;

use crate::escape::{escape_markup_into, escape_string_into, is_identifier};
use crate::math::TypstMath;
use crate::source_map::{SourceMap, SourceMapBlockKind, SourceMapEntry};

/// マークアップモードの要素。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Markup {
    /// 文字どおりに表示するテキスト。印字のときにエスケープする。
    Text(String),
    /// エスケープせずに出す、変換器が決めた固定のマークアップ（空段落の `\u{a0}` など）。
    Fixed(&'static str),
    /// 段落の区切り（空行）。
    ParBreak,
    /// ユーザーが書いた Typst のソース（RawTypst）。そのまま出し、改行で終わらせる。
    Verbatim(String),
    /// `#` で埋め込む式。
    Embed(Expr),
    /// `#set` ルール。改行で終わらせる。
    Set(Call),
    /// 数式。`block` が真ならディスプレイ（`$ .. $`）、偽ならインライン（`$..$`）。
    Equation {
        /// 検査済みの式。
        math: TypstMath,
        /// ディスプレイの式か。
        block: bool,
    },
    /// ソースマップにノード ID と範囲を記録する部分。
    Mapped {
        /// ブロックの ID。
        node_id: String,
        /// ブロックの種類。
        kind: SourceMapBlockKind,
        /// 中身。
        body: Vec<Markup>,
    },
}

/// コードモードの式。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Expr {
    /// 関数の呼び出し。
    Call(Call),
    /// 文字列リテラル。印字のときにエスケープする。
    Str(String),
    /// 整数リテラル。
    Int(i64),
    /// 浮動小数点数リテラル。
    Float(f64),
    /// 真偽値。
    Bool(bool),
    /// `none`。
    None,
    /// 配列。
    Array(Vec<Expr>),
    /// 辞書。キーは文字列のキー（`"key": value`）として出す。
    Dict(Vec<(String, Expr)>),
    /// マークアップの埋め込み（`[..]`）。
    Content(Vec<Markup>),
    /// 検査済みの相対長のリテラル（`"60%"`・`"100pt"` など）。
    Length(String),
    /// 変換器が決めた固定のコード（`100%`・`0.5pt + gray` など）。ユーザーの入力を入れない。
    Fixed(&'static str),
}

/// 関数の呼び出し `path(args)[content]..`。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Call {
    /// 呼び出す関数のパス（`ext.theorem-box.theorem` なら 3 要素）。
    pub(crate) path: Vec<Ident>,
    /// 括弧の中の引数。
    pub(crate) args: Vec<Arg>,
    /// 後ろに続く中身の引数（`[..]`）。
    pub(crate) content: Vec<Vec<Markup>>,
}

impl Call {
    /// 引数の無い呼び出しを作る。
    pub(crate) fn new(name: &'static str) -> Self {
        Self {
            path: vec![Ident::fixed(name)],
            args: Vec::new(),
            content: Vec::new(),
        }
    }

    /// 位置引数を足す。
    pub(crate) fn arg(mut self, value: Expr) -> Self {
        self.args.push(Arg::Positional(value));
        self
    }

    /// 名前付き引数を足す。
    pub(crate) fn named(mut self, name: &'static str, value: Expr) -> Self {
        self.args.push(Arg::Named(Ident::fixed(name), value));
        self
    }

    /// 後ろに続く中身の引数を足す。
    pub(crate) fn content(mut self, body: Vec<Markup>) -> Self {
        self.content.push(body);
        self
    }
}

/// 関数の引数。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Arg {
    /// 位置引数。
    Positional(Expr),
    /// 名前付き引数 `name: value`。
    Named(Ident, Expr),
    /// 展開 `..value`。
    Spread(Expr),
}

/// 埋め込んでよいと確かめた識別子。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Ident(Cow<'static, str>);

impl Ident {
    /// 変換器が決めた固定の識別子。
    pub(crate) const fn fixed(name: &'static str) -> Self {
        Self(Cow::Borrowed(name))
    }

    /// 検査済みの識別子。`check` が偽なら `None` を返す。
    pub(crate) fn checked(name: &str, check: fn(&str) -> bool) -> Option<Self> {
        check(name).then(|| Self(Cow::Owned(name.to_owned())))
    }
}

/// マークアップの並びを Typst のソースとソースマップに印字する。`prefix`（プリアンブル。改行で終わる）の後に続け、
/// ソースマップの範囲は `prefix` を含むソース全体の中の位置にする。
pub(crate) fn print(
    prefix: String,
    markup: &[Markup],
    emit_source_map: bool,
) -> (String, SourceMap) {
    let mut printer = Printer {
        out: prefix,
        entries: Vec::new(),
        emit_source_map,
        after_code: false,
    };
    printer.markup(markup);
    (printer.out, SourceMap::new(printer.entries))
}

/// 印字の状態。
struct Printer {
    out: String,
    entries: Vec<SourceMapEntry>,
    emit_source_map: bool,
    /// 直前に出したのが埋め込みの式か。次のテキストの先頭のエスケープに使う。
    after_code: bool,
}

impl Printer {
    fn markup(&mut self, markup: &[Markup]) {
        for item in markup {
            match item {
                Markup::Text(text) => {
                    if !text.is_empty() {
                        escape_markup_into(text, self.after_code, &mut self.out);
                        self.after_code = false;
                    }
                }
                Markup::Fixed(fixed) => {
                    self.out.push_str(fixed);
                    self.after_code = false;
                }
                Markup::ParBreak => {
                    self.out.push_str("\n\n");
                    self.after_code = false;
                }
                Markup::Verbatim(src) => {
                    self.out.push_str(src);
                    // 末尾の行コメント（`// ..`）が後ろの出力（`]` など）を隠さないようにする。`RawTypst` の
                    // 検査（`raw_typst::check_raw_typst`）も同じ関数で改行を足す
                    if needs_trailing_newline(src) {
                        self.out.push('\n');
                    }
                    self.after_code = false;
                }
                Markup::Embed(expr) => {
                    self.out.push('#');
                    self.expr(expr);
                    self.after_code = true;
                }
                Markup::Set(call) => {
                    self.out.push_str("#set ");
                    self.call(call);
                    self.out.push('\n');
                    self.after_code = false;
                }
                Markup::Equation { math, block } => {
                    let source = if *block {
                        math.display_source()
                    } else {
                        math.inline_source()
                    };
                    self.out.push_str(&source);
                    self.after_code = false;
                }
                Markup::Mapped {
                    node_id,
                    kind,
                    body,
                } => {
                    // 親を子より先に並べるため、先に場所を取っておく
                    let index = self.entries.len();
                    let start = self.out.len();
                    if self.emit_source_map {
                        self.entries.push(SourceMapEntry {
                            byte_range: start..start,
                            node_id: node_id.clone(),
                            kind: *kind,
                        });
                    }
                    self.markup(body);
                    if let Some(entry) = self.entries.get_mut(index) {
                        entry.byte_range.end = self.out.len();
                    }
                }
            }
        }
    }

    fn expr(&mut self, expr: &Expr) {
        match expr {
            Expr::Call(call) => self.call(call),
            Expr::Str(text) => {
                self.out.push('"');
                escape_string_into(text, &mut self.out);
                self.out.push('"');
            }
            Expr::Int(value) => {
                // i64::MIN は `-` と範囲外の整数に分かれて読まれるので、式で書く
                if *value == i64::MIN {
                    self.out.push_str("(-9223372036854775807 - 1)");
                } else {
                    let _ = write!(self.out, "{value}");
                }
            }
            Expr::Float(value) => {
                // Debug は `1.0`・`1e300` のように、Typst でも浮動小数点数として読める形になる
                let _ = write!(self.out, "{value:?}");
            }
            Expr::Bool(value) => self.out.push_str(if *value { "true" } else { "false" }),
            Expr::None => self.out.push_str("none"),
            Expr::Array(items) => {
                self.out.push('(');
                for (index, item) in items.iter().enumerate() {
                    if index > 0 {
                        self.out.push_str(", ");
                    }
                    self.expr(item);
                }
                // 要素 1 つの配列は `(a,)` と書く（`(a)` は括弧の式になる）
                if items.len() == 1 {
                    self.out.push(',');
                }
                self.out.push(')');
            }
            Expr::Dict(entries) => {
                if entries.is_empty() {
                    self.out.push_str("(:)");
                    return;
                }
                self.out.push('(');
                for (index, (key, value)) in entries.iter().enumerate() {
                    if index > 0 {
                        self.out.push_str(", ");
                    }
                    self.expr(&Expr::Str(key.clone()));
                    self.out.push_str(": ");
                    self.expr(value);
                }
                self.out.push(')');
            }
            Expr::Content(body) => self.content(body),
            Expr::Length(length) => {
                debug_assert!(crate::escape::is_relative_length(length), "{length}");
                self.out.push_str(length);
            }
            Expr::Fixed(code) => self.out.push_str(code),
        }
    }

    fn call(&mut self, call: &Call) {
        for (index, ident) in call.path.iter().enumerate() {
            if index > 0 {
                self.out.push('.');
            }
            self.out.push_str(&ident.0);
        }
        if !call.args.is_empty() || call.content.is_empty() {
            self.out.push('(');
            for (index, arg) in call.args.iter().enumerate() {
                if index > 0 {
                    self.out.push_str(", ");
                }
                match arg {
                    Arg::Positional(value) => self.expr(value),
                    Arg::Named(name, value) => {
                        debug_assert!(is_identifier(&name.0), "{}", name.0);
                        self.out.push_str(&name.0);
                        self.out.push_str(": ");
                        self.expr(value);
                    }
                    Arg::Spread(value) => {
                        self.out.push_str("..");
                        self.expr(value);
                    }
                }
            }
            self.out.push(')');
        }
        for body in &call.content {
            self.content(body);
        }
    }

    fn content(&mut self, body: &[Markup]) {
        self.out.push('[');
        self.after_code = false;
        self.markup(body);
        self.out.push(']');
    }
}

/// ユーザーが書いた Typst のソース（`Markup::Verbatim`）の後ろに、改行を足すか。改行で終わらなければ足す。
///
/// 出力と `RawTypst` の検査（`raw_typst::check_raw_typst`）で同じ改行を足すために、この 1 か所で決める。
pub(crate) fn needs_trailing_newline(src: &str) -> bool {
    !src.ends_with('\n')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn print_markup(markup: &[Markup]) -> String {
        print(String::new(), markup, true).0
    }

    #[test]
    fn prints_literals_in_code_mode() {
        let call = Call::new("f")
            .arg(Expr::Str("a\"b".into()))
            .arg(Expr::Int(-3))
            .arg(Expr::Int(i64::MIN))
            .arg(Expr::Float(1.0))
            .arg(Expr::Float(1e300))
            .arg(Expr::Bool(true))
            .arg(Expr::None)
            .arg(Expr::Array(vec![]))
            .arg(Expr::Array(vec![Expr::Int(1)]))
            .arg(Expr::Array(vec![Expr::Int(1), Expr::Int(2)]))
            .arg(Expr::Dict(vec![]))
            .arg(Expr::Dict(vec![("a b".into(), Expr::Int(1))]))
            .named("key", Expr::Fixed("100%"));
        assert_eq!(
            print_markup(&[Markup::Embed(Expr::Call(call))]),
            r#"#f("a\"b", -3, (-9223372036854775807 - 1), 1.0, 1e300, true, none, (), (1,), (1, 2), (:), ("a b": 1), key: 100%)"#
        );
    }

    #[test]
    fn prints_calls_with_content_arguments() {
        let call = Call::new("list")
            .content(vec![Markup::Text("a".into())])
            .content(vec![Markup::Text("b".into())]);
        assert_eq!(
            print_markup(&[Markup::Embed(Expr::Call(call))]),
            "#list[a][b]"
        );
        assert_eq!(
            print_markup(&[Markup::Embed(Expr::Call(Call::new("pagebreak")))]),
            "#pagebreak()"
        );
    }

    #[test]
    fn escapes_text_right_after_embedded_code() {
        let strong = Markup::Embed(Expr::Call(
            Call::new("strong").content(vec![Markup::Text("(a)".into())]),
        ));
        assert_eq!(
            print_markup(&[strong.clone(), Markup::Text("(b).".into()), strong]),
            r"#strong[(a)]\(b).#strong[(a)]"
        );
    }

    #[test]
    fn ends_verbatim_source_and_set_rules_with_newline() {
        let markup = [
            Markup::Embed(Expr::Content(vec![
                Markup::Set(Call::new("par").named("justify", Expr::Bool(false))),
                Markup::Verbatim("// comment".into()),
            ])),
            Markup::ParBreak,
            Markup::Verbatim("#x\n".into()),
        ];
        assert_eq!(
            print_markup(&markup),
            "#[#set par(justify: false)\n// comment\n]\n\n#x\n"
        );
    }

    #[test]
    fn records_nested_ranges_parent_first() {
        let markup = [Markup::Mapped {
            node_id: "outer".into(),
            kind: SourceMapBlockKind::Other,
            body: vec![
                Markup::Text("a".into()),
                Markup::Mapped {
                    node_id: "inner".into(),
                    kind: SourceMapBlockKind::RawTypst,
                    body: vec![Markup::Text("b".into())],
                },
            ],
        }];
        let (source, map) = print(String::new(), &markup, true);
        assert_eq!(source, "ab");
        let ids: Vec<_> = map
            .entries()
            .iter()
            .map(|entry| (entry.node_id.as_str(), entry.byte_range.clone(), entry.kind))
            .collect();
        assert_eq!(
            ids,
            [
                ("outer", 0..2, SourceMapBlockKind::Other),
                ("inner", 1..2, SourceMapBlockKind::RawTypst)
            ]
        );

        let (_, map) = print(String::new(), &markup, false);
        assert_eq!(map.entries(), []);
    }
}
