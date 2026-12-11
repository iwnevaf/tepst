// 初版: Claude Code / claude-opus-5-5 / 2026-11-05 (#109)

//! 数式 1 つの変換と検査（`docs/03_rust_engine.md` §2.1）。
//!
//! `convert` と `MathEngine`（03 §3.6）の両方が [`convert_math`] を呼び、本文の表示と PDF で式の変換の結果を
//! 変えない。1 つの式の誤りで文書全体の構文を壊さないように、実際に埋め込む形（`$` で囲んだもの）で構文検査し、
//! 1 つの式になることを確かめる。手書きの Typst の式は `#`（コードの埋め込み）と、`#` を書かずに標準ライブラリに
//! 届く `std` を禁止する（#77、03 §2.7）。LaTeX の式は `latex.rs` で Typst に変換してから同じ検査をし、`#` は
//! 許可リストの呼び出しだけを許す（#110）。
//!
//! 数式モードの中身はエスケープしない。ユーザーが書いた式をそのまま埋め込むので、埋め込んでよい形かどうかを
//! ここで検査し、通ったものだけを [`TypstMath`] として返す。

use std::ops::Range;

use tepst_model::MathSyntax;
use typst_syntax::{LinkedNode, SyntaxKind, ast};

use crate::latex::{self, LatexError};

/// 検査を通った Typst の数式の本体（前後の空白を除き、`$` を含まない）。
///
/// [`convert_math`] だけが作る。インライン（`$..$`）とディスプレイ（`$ .. $`）のどちらで埋め込んでも
/// 1 つの式になり、`std` を含まない。`#` は、LaTeX から変換した式の許可リストの呼び出し（03 §2.7）
/// だけを含みうる。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TypstMath {
    /// 式の本体。
    body: String,
    /// 本体に式の中身が無い（空か、空白とコメントだけ）か。Typst は、`$ $`・`$ /* a */ $` をインラインの式として
    /// 組版する（`$` の内側の空白で区別するため）ので、ディスプレイの形を変える。
    blank: bool,
    /// `src` の中で本体が始まるバイト位置（前の空白の長さ）。LaTeX から変換した式は `src` を指せないので `None`。
    src_start: Option<usize>,
    /// 式の出どころ。本体を書き換えたとき（[`TypstMath::with_trailing`]）に同じ規則で検査し直す。
    origin: Origin,
}

impl TypstMath {
    /// 式の本体。
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.body
    }

    /// `src` の中で本体が始まるバイト位置。本体の位置を `src` の位置に直すのに使う（本体は `src` の部分文字列）。
    /// LaTeX から変換した式は、本体が `src` の部分文字列でないので `None`。
    #[must_use]
    pub fn src_start(&self) -> Option<usize> {
        self.src_start
    }

    /// 本体の末尾に句読点 `mark` を足した式（`$ x, $`。ADR-0011、03 §2.7）。
    ///
    /// 字句を壊さない足し方を、直接・空白の後の順に試し、最初に通ったものを返す。通るのは、足した形が
    /// [`convert_math`] と同じ検査を通り、元の本体の字句がそのまま残り、`mark` が式の直下の 1 つの字句に
    /// なるときである。
    ///
    /// - 足すと別の字句になる本体（`..` に `.` で `...`、`1` に `.` で `1.` など）は、空白の後に足す。
    /// - 行コメントで終わる本体と、行末の `\\`（ディスプレイの改行）で終わる本体は無い。前者は閉じの `$` が
    ///   コメントに入り、後者はインラインの形で閉じの `$` がエスケープになるので、[`convert_math`] が誤りにする
    ///   （03 §2.7）。それでも、足した字がコメントやエスケープに取り込まれる形は、字句の比較で落とす。
    ///
    /// どれも通らなければ `None` を返し、呼び出し側は句読点を式の外に残す。
    #[must_use]
    pub fn with_trailing(&self, mark: char) -> Option<Self> {
        let original = top_level_leaves(&self.body)?;
        ["", " "].into_iter().find_map(|separator| {
            let mut body = String::with_capacity(self.body.len() + separator.len() + 4);
            body.push_str(&self.body);
            body.push_str(separator);
            body.push(mark);
            let mut leaves = top_level_leaves(&body)?;
            let (last, is_top_level) = leaves.pop()?;
            let mut text = [0; 4];
            let appended = last.1 == *mark.encode_utf8(&mut text) && is_top_level;
            let unchanged = leaves.len() == original.len()
                && leaves
                    .iter()
                    .zip(&original)
                    .all(|(new, old)| new.0 == old.0);
            if !(appended && unchanged) {
                return None;
            }
            let lead = self.src_start;
            finish(&body, lead, self.origin).ok()
        })
    }

    /// インラインの式として埋め込む形（`$..$`）。
    #[must_use]
    pub fn inline_source(&self) -> String {
        wrap(&self.body, Mode::Inline)
    }

    /// ディスプレイの式として埋め込む形（`$ .. $`）。
    ///
    /// 本体に式の中身が無いときは `$ "" $` にする。そのまま `$  $` や `$ /* a */ $` を出すと、Typst は
    /// インラインの式として組版するためである（03 §2.7）。
    #[must_use]
    pub fn display_source(&self) -> String {
        if self.blank {
            BLANK_DISPLAY.to_owned()
        } else {
            wrap(&self.body, Mode::Display)
        }
    }
}

/// 数式の誤り。
///
/// メッセージ（`Display`）は開発者向けの診断で、画面に出すときは [`MathErrorKind`] から翻訳する（03 §2.7）。
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{kind}")]
pub struct MathError {
    /// 誤りの種類。
    pub kind: MathErrorKind,
    /// 誤りの場所。`src` の中の UTF-8 のバイト範囲。構文の誤りが本体の外（閉じの `$` が無い、など）を指すときは、
    /// 本体の末尾の幅の無い範囲にする。`src` を検査しない誤り（`UnsupportedSyntax`）では `None`。
    pub range: Option<Range<usize>>,
}

/// 数式の誤りの種類。
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum MathErrorKind {
    /// 単体の式のコンパイル（評価・組版）が失敗した（03 §2.1）。
    #[error("数式を組版できません: {message}")]
    Runtime {
        /// Typst の診断のメッセージ。
        message: String,
    },
    /// Typst の構文の誤り。
    #[error("数式の構文が正しくありません: {message}")]
    Syntax {
        /// `typst-syntax` のメッセージ（英語。診断用）。
        message: String,
    },
    /// 式の途中の `$` で式が閉じ、1 つの式にならない（`a$ b $c` など）。
    #[error("数式の途中に $ があります")]
    NotSingleEquation,
    /// 手書きの Typst の式に、コードを実行できるもの（`#` のコードの埋め込みか、標準ライブラリに届く `std`）が
    /// ある（#77、03 §2.7）。必要なら `RawTypst` のブロックで書く。
    #[error(
        "数式の中では # と std を使えません。Typst のコードは RawTypst のブロックに書いてください"
    )]
    CodeNotAllowed,
    /// LaTeX の式を Typst に変換した結果に、使ってよいもの以外のコードの実行（`#`）か `std` がある
    /// （#77、#110、03 §2.7）。`\text{#panic(1)}`・`\includegraphics{x.png}`・`\textcolor{panic(1)}{y}` など。
    #[error(
        "この LaTeX の式は、Typst に変換するとコードの実行や外部ファイルの読み込み、極端な大きさの値を伴うため使えません"
    )]
    LatexNotAllowed,
    /// LaTeX の式が複雑すぎる（長いか、入れ子が深い）。変換器がスタックを使い切って落ちるのを防ぐための上限（#110）。
    #[error("数式が複雑すぎます（長すぎるか、入れ子が深すぎます）")]
    TooComplex,
    /// Phase 1 で使えない LaTeX の命令（マクロや演算子の定義、`\over` などの中置の命令）。
    #[error("この LaTeX の命令は使えません: \\{command}")]
    UnsupportedCommand {
        /// 命令の名前（`\` を除く）。
        command: String,
    },
    /// LaTeX を変換できなかった。変換器が panic したか、変換器が誤りをコメントにして出力した
    /// （`}` だけの式は `/* LaTeX Error: } */` になり、そのままだと内容が黙って消える）。
    #[error("LaTeX を Typst に変換できませんでした")]
    ConversionFailed,
}

impl From<LatexError> for MathErrorKind {
    fn from(error: LatexError) -> Self {
        match error {
            LatexError::TooComplex => Self::TooComplex,
            LatexError::UnsupportedCommand(command) => Self::UnsupportedCommand { command },
            LatexError::Panicked => Self::ConversionFailed,
        }
    }
}

/// 数式 1 つを Typst の式に変換し、埋め込んでよいか検査する（03 §2.1）。
///
/// `typst` は `src` の前後の空白を除いてそのまま検査する。`latex`・`latex-gui` は Typst に変換してから、
/// 同じ検査（構文・1 つの式か）を行う。コードの実行は、手書きの Typst では `#` と `std` を一切禁止し、
/// LaTeX の変換結果では許可リストの関数の呼び出し以外の `#` と、`std`、コメントを禁止する
/// （03 §2.7）。インラインとディスプレイの区別は呼び出し側がノード種別で決める（[`TypstMath::inline_source`]・
/// [`TypstMath::display_source`]）。どちらの形でも 1 つの式になることを確かめるので、結果は区別に依らない。
///
/// # Errors
///
/// 構文の誤り、式の途中の `$`、使えないコードの実行（`#`・`std`）は [`MathError`] を返す。LaTeX の式は、
/// 複雑すぎる式・使えない命令・変換の失敗も [`MathError`] になる。LaTeX の式の誤りの `range` は `None` である
/// （変換の後の Typst の位置は、`src` の位置にならない）。
pub fn convert_math(src: &str, syntax: MathSyntax) -> Result<TypstMath, MathError> {
    match syntax {
        MathSyntax::Typst => {
            let body = src.trim();
            // 前の空白を除いた分だけ、本体の位置が `src` の中でずれる
            let lead = src.len() - src.trim_start().len();
            finish(body, Some(lead), Origin::Handwritten)
        }
        MathSyntax::Latex | MathSyntax::LatexGui => {
            let typst = latex::to_typst(src).map_err(|error| MathError {
                kind: error.into(),
                range: None,
            })?;
            finish(typst.trim(), None, Origin::Converted)
        }
    }
}

/// 式の出どころ。コードの実行の検査の規則が違う。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Origin {
    /// ユーザーが書いた Typst。`#` と `std` を禁止する。
    Handwritten,
    /// LaTeX から変換した Typst。許可リストの呼び出し以外の `#` と `std`、コメントを禁止する。
    Converted,
}

/// 本体を両方の形で検査し、[`TypstMath`] にする。`lead` は `src` の中での本体の開始位置（`None` なら誤りの場所を
/// 返さない）。
fn finish(body: &str, lead: Option<usize>, origin: Origin) -> Result<TypstMath, MathError> {
    check(body, lead, Mode::Inline, origin)?;
    check(body, lead, Mode::Display, origin)?;
    Ok(TypstMath {
        body: body.to_owned(),
        blank: !is_display_block(body),
        src_start: lead,
        origin,
    })
}

/// 字句の種類と文字列。
type Leaf = (SyntaxKind, String);

/// 本体をディスプレイの形で埋め込んだときの、空白を除く字句の並び（閉じの `$` を除く）。各字句には、式の直下
/// （`Equation` の中の `Math` の子）にあるかを添える。開きの `$` から始まる。式にならなければ `None`。
fn top_level_leaves(body: &str) -> Option<Vec<(Leaf, bool)>> {
    let root = typst_syntax::parse(&wrap(body, Mode::Display));
    let root = LinkedNode::new(&root);
    let equation = root.children().next()?;
    if equation.kind() != SyntaxKind::Equation {
        return None;
    }
    let mut leaves = Vec::new();
    collect_leaves(&equation, &mut leaves);
    // 閉じの `$`
    leaves.pop();
    Some(leaves)
}

/// `node` の下の、空白を除く字句を集める。
fn collect_leaves(node: &LinkedNode<'_>, out: &mut Vec<(Leaf, bool)>) {
    if node.get().children().next().is_none() {
        // 子の無い内側のノード（空の本体の `Math`）は字句ではない
        if node.kind() != SyntaxKind::Space && !node.get().leaf_text().is_empty() {
            let is_top_level = node.parent_kind() == Some(SyntaxKind::Math)
                && node
                    .parent()
                    .and_then(LinkedNode::parent_kind)
                    .is_some_and(|kind| kind == SyntaxKind::Equation);
            out.push((
                (node.kind(), node.get().leaf_text().to_string()),
                is_top_level,
            ));
        }
        return;
    }
    for child in node.children() {
        collect_leaves(&child, out);
    }
}

/// LaTeX の変換結果で、`#` に続けて呼んでよい関数。
///
/// 変換器は `\text{..}` を `#text[..]` に、`\hspace{1em}` を `#h(1em)` に、`\boxed{x}` を `#box(..)[..]` に、
/// `\underline{x}` を `#underline[x]` にする（実測）。どれも見た目を変えるだけで、ファイルを読まず、コードを
/// 評価しない。`#image`（`\includegraphics`）・`#link`・`#include`・`#import`・`#set`・`#show` などは含めない。
/// 引数は [`is_plain_argument`] の形に限る。
const ALLOWED_CALLS: &[&str] = &[
    "text",
    "h",
    "box",
    "underline",
    "overline",
    "strike",
    "highlight",
    "hide",
];

/// LaTeX の変換結果の、数の引数の絶対値の上限（単位を問わない）。
///
/// `\hspace{1e308pt}` は `#h(1e308pt)` になり、Typst 0.15.1 のレイアウトが panic する（実測）。手書きの Typst の
/// 式では数式モードの `1e308pt` は長さにならないので、数式の経路でこの値に届くのは許可リストの呼び出しだけである。
/// 見た目の調整に使う値（`1em`・`0.5pt`・`20%`・`700` など）より十分に大きくする。
const MAX_ARGUMENT_MAGNITUDE: f64 = 1000.0;

/// 中身の無いディスプレイの式。空の文字列を中身にして、ディスプレイの式として組版させる。
const BLANK_DISPLAY: &str = "$ \"\" $";

/// 本体をディスプレイの形で埋め込んだとき、Typst がディスプレイの式として扱うか。
///
/// [`check`] を通った本体に使う（ただ 1 つの式になる）。
fn is_display_block(body: &str) -> bool {
    let root = typst_syntax::parse(&wrap(body, Mode::Display));
    root.children()
        .find_map(typst_syntax::SyntaxNode::cast::<ast::Equation>)
        .is_some_and(ast::Equation::block)
}

/// 式の埋め込み方。
#[derive(Debug, Clone, Copy)]
enum Mode {
    /// `$..$`。
    Inline,
    /// `$ .. $`。
    Display,
}

impl Mode {
    /// 本体の前に付けるもの。
    const fn open(self) -> &'static str {
        match self {
            Self::Inline => "$",
            Self::Display => "$ ",
        }
    }

    /// 本体の後ろに付けるもの。
    const fn close(self) -> &'static str {
        match self {
            Self::Inline => "$",
            Self::Display => " $",
        }
    }
}

/// 本体を埋め込む形にする。
fn wrap(body: &str, mode: Mode) -> String {
    let mut out = String::with_capacity(body.len() + 4);
    out.push_str(mode.open());
    out.push_str(body);
    out.push_str(mode.close());
    out
}

/// 本体 `body` を `mode` の形で埋め込み、マークアップとして構文解析して検査する。
///
/// `lead` は `src` の中での本体の開始位置で、誤りの場所を `src` の中の位置に直すのに使う。`None` なら
/// 誤りの場所を返さない（LaTeX から変換した式。変換の後の位置は `src` の位置にならない）。
fn check(body: &str, lead: Option<usize>, mode: Mode, origin: Origin) -> Result<(), MathError> {
    let wrapped = wrap(body, mode);
    let root = typst_syntax::parse(&wrapped);
    let root = LinkedNode::new(&root);
    // 埋め込んだ形の中の範囲を `src` の中の範囲に直す。本体の外（`$` など）を指すなら `None`
    let open = mode.open().len();
    let to_src = |range: Range<usize>| {
        let lead = lead?;
        (range.start >= open && range.end <= open + body.len())
            .then(|| range.start - open + lead..range.end - open + lead)
    };

    // コードを実行できるもの。構文の誤りより先に見る。本体の末尾の `#` は閉じの `$` を食って構文の誤り
    // （`unclosed delimiter`）にもなるが、`#` を使えないことのほうがユーザーに伝わる
    let forbidden = match origin {
        Origin::Handwritten => {
            find_node(&root, &is_code).map(|node| (node, MathErrorKind::CodeNotAllowed))
        }
        Origin::Converted => find_node(&root, &is_forbidden_in_converted).map(|node| {
            // 変換器は、誤りをコメントにして出力する（`}` は `/* LaTeX Error: } */`）。内容が黙って消えるので誤りにする
            let kind = if matches!(
                node.kind(),
                SyntaxKind::LineComment | SyntaxKind::BlockComment
            ) {
                MathErrorKind::ConversionFailed
            } else {
                MathErrorKind::LatexNotAllowed
            };
            (node, kind)
        }),
    };
    if let Some((node, kind)) = forbidden {
        return Err(MathError {
            kind,
            range: to_src(node.range()),
        });
    }

    // 構文の誤り（閉じの `$` が `//` に隠れる、なども含む）
    if root.get().diagnosis().errors {
        // メッセージと範囲は同じ誤りのノードから取る
        let error = find_node(&root, &|node| node.kind() == SyntaxKind::Error);
        let message = error
            .as_ref()
            .and_then(|node| node.get().errors_and_warnings().0.into_iter().next())
            .map_or_else(String::new, |diagnostic| diagnostic.message.to_string());
        // 誤りが本体の外（開きの `$` など）を指すときは、本体の末尾を指す。閉じの `$` を壊したもの
        // （末尾の `\`・閉じていない `//`・`/*` など）は本体の末尾にあることが多い
        let range = lead.map(|lead| {
            let end = lead + body.len();
            error
                .and_then(|node| to_src(node.range()))
                .unwrap_or(end..end)
        });
        return Err(MathError {
            kind: MathErrorKind::Syntax { message },
            range,
        });
    }

    // 1 つの式になるか。`a$ b $c` は構文は正しいが、式・テキスト・式の 3 つに分かれる
    let mut children = root.children();
    let first = children.next();
    let is_single = first
        .as_ref()
        .is_some_and(|node| node.kind() == SyntaxKind::Equation)
        && children.next().is_none();
    if !is_single {
        // 最初の式を閉じた `$` を指す
        let range = first
            .filter(|node| node.kind() == SyntaxKind::Equation)
            .map(|node| node.range())
            .and_then(|range| to_src(range.end - 1..range.end));
        return Err(MathError {
            kind: MathErrorKind::NotSingleEquation,
            range,
        });
    }

    Ok(())
}

/// コードを実行できるノードか（03 §2.7）。
///
/// - `#`（`Hash` のトークン）: コードの埋め込み。文字列（`"#"`）とエスケープ（`\#`）の中の `#` はトークンにならない。
/// - 名前 `std` の識別子（数式の `MathIdent`、コードの `Ident`）: Typst の数式モードの名前の解決は、数式のスコープに
///   無い名前のうち `std` だけを標準ライブラリ全体（`global`）に結び付ける（typst-library 0.15.1 の
///   `Scopes::get_in_math`）。`std.eval(..)`・`std.read(..)` のように、`#` を書かずに任意の関数を呼べる。
///   `x.std`（1 文字の名前の後）と `x_std` は、数式では `std` を名前として解決する。`ab.std`（2 文字以上の名前の
///   後）の `std` はフィールドの参照（`MathFieldAccess`）のフィールドになり、名前としては解決しないが、区別せずに
///   落とす。
fn is_code(node: &LinkedNode<'_>) -> bool {
    match node.kind() {
        SyntaxKind::Hash => true,
        SyntaxKind::MathIdent | SyntaxKind::Ident => node.get().leaf_text() == "std",
        _ => false,
    }
}

/// LaTeX の変換結果で、使えないノードか（03 §2.7）。
///
/// - コメント。変換器は誤りをコメントにして出力し、内容が黙って消える。`\text{//}` のようなユーザーの文字列が
///   コメントになるのも誤りとして扱う。
/// - 名前 `std`。手書きの Typst と同じ理由（[`is_code`]）。
/// - `#`。直後が [`ALLOWED_CALLS`] の関数の呼び出しで、引数が [`is_plain_argument`] だけのものは許す。
///   呼び出しの中身（`[..]` の中の `#` など）は、木のすべてのノードを調べるので、同じ規則で検査される。
fn is_forbidden_in_converted(node: &LinkedNode<'_>) -> bool {
    match node.kind() {
        SyntaxKind::LineComment | SyntaxKind::BlockComment => true,
        SyntaxKind::MathIdent | SyntaxKind::Ident => node.get().leaf_text() == "std",
        SyntaxKind::Hash => !is_allowed_embed(node),
        _ => false,
    }
}

/// `#` の直後が、評価してもコードを実行しないものか。
///
/// 許可リストの関数の、普通の引数だけの呼び出しと、リテラル（変換器は `\begin{matrix}` を
/// `mat(delim: #none, ..)` にする。実測）。
fn is_allowed_embed(hash: &LinkedNode<'_>) -> bool {
    let Some(next) = hash.next_sibling() else {
        return false;
    };
    match next.kind() {
        SyntaxKind::None | SyntaxKind::Auto | SyntaxKind::Bool | SyntaxKind::Str => true,
        SyntaxKind::Int | SyntaxKind::Float | SyntaxKind::Numeric => is_moderate_number(&next),
        SyntaxKind::FuncCall => is_allowed_call(&next),
        _ => false,
    }
}

/// 許可リストの関数の、普通の引数だけの呼び出しか。
fn is_allowed_call(call: &LinkedNode<'_>) -> bool {
    let mut children = call.children();
    let name_is_allowed = children.next().is_some_and(|callee| {
        callee.kind() == SyntaxKind::Ident
            && ALLOWED_CALLS.contains(&callee.get().leaf_text().as_str())
    });
    // 呼び出しの子は、関数名と引数（`Args`）だけである
    name_is_allowed
        && children.all(|args| {
            args.kind() == SyntaxKind::Args && args.children().all(|arg| is_plain_argument(&arg))
        })
}

/// 引数の 1 つ（`Args` の子）が、コードを評価しない形か。
///
/// 数・長さ・文字列・名前・内容のブロック（`[..]`。中の `#` は別に検査される）と、それらの名前付き引数・符号・
/// 算術だけを許す。関数の呼び出し・フィールドの参照・無名関数などは許さない。`\textcolor{panic(1)}{y}` は
/// `#text(fill: panic(1))[y]` になるので、引数にコードを書けると変換結果から任意の関数を呼べてしまう（実測）。
fn is_plain_argument(node: &LinkedNode<'_>) -> bool {
    match node.kind() {
        SyntaxKind::LeftParen
        | SyntaxKind::RightParen
        | SyntaxKind::Comma
        | SyntaxKind::Colon
        | SyntaxKind::Space
        | SyntaxKind::Plus
        | SyntaxKind::Minus
        | SyntaxKind::Star
        | SyntaxKind::Slash
        | SyntaxKind::Bool
        | SyntaxKind::Str
        | SyntaxKind::None
        | SyntaxKind::Auto
        | SyntaxKind::Ident
        | SyntaxKind::ContentBlock => true,
        SyntaxKind::Int | SyntaxKind::Float | SyntaxKind::Numeric => is_moderate_number(node),
        SyntaxKind::Named | SyntaxKind::Unary | SyntaxKind::Binary | SyntaxKind::Parenthesized => {
            node.children().all(|child| is_plain_argument(&child))
        }
        _ => false,
    }
}

/// 数のリテラル（`Int`・`Float`・`Numeric`）の絶対値が [`MAX_ARGUMENT_MAGNITUDE`] 以下か。無限大と NaN は含めない。
fn is_moderate_number(node: &LinkedNode<'_>) -> bool {
    let value = if let Some(int) = node.cast::<ast::Int>() {
        // 上限との比較だけに使うので、f64 への丸めは問題にならない
        #[expect(clippy::cast_precision_loss, reason = "上限との比較だけに使う")]
        let value = int.get() as f64;
        value
    } else if let Some(float) = node.cast::<ast::Float>() {
        float.get()
    } else if let Some(numeric) = node.cast::<ast::Numeric>() {
        numeric.get().0
    } else {
        return false;
    };
    value.abs() <= MAX_ARGUMENT_MAGNITUDE
}

/// `pred` を満たす最初のノード（行きがけ順）。
fn find_node<'a>(
    node: &LinkedNode<'a>,
    pred: &dyn Fn(&LinkedNode<'_>) -> bool,
) -> Option<LinkedNode<'a>> {
    if pred(node) {
        return Some(node.clone());
    }
    node.children().find_map(|child| find_node(&child, pred))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn typst(src: &str) -> Result<TypstMath, MathError> {
        convert_math(src, MathSyntax::Typst)
    }

    fn error_kind(src: &str) -> MathErrorKind {
        typst(src).expect_err(src).kind
    }

    fn trailing(src: &str, syntax: MathSyntax, mark: char) -> Option<String> {
        convert_math(src, syntax)
            .expect(src)
            .with_trailing(mark)
            .map(|math| math.as_str().to_owned())
    }

    #[test]
    fn appends_trailing_punctuation_without_breaking_tokens() {
        let cases = [
            ("x", ',', "x,"),
            ("  a + b ", '.', "a + b."),
            ("", ',', ","),
            ("x^2", '.', "x^2."),
            ("1/2", ';', "1/2;"),
            ("f(x)", '。', "f(x)。"),
            // 途中の行コメントは、末尾に足した字に及ばない
            ("x // c\n+ y", ',', "x // c\n+ y,"),
            // エスケープした `\` の後にも足せる
            (r"a \\", ',', r"a \\,"),
            ("1", '.', "1."),
            // 別の字句にならない
            ("a ..", '.', "a .. ."),
        ];
        for (src, mark, expected) in cases {
            assert_eq!(
                trailing(src, MathSyntax::Typst, mark).as_deref(),
                Some(expected),
                "{src:?}"
            );
        }
        let math = typst(" x").unwrap().with_trailing(',').unwrap();
        // 本体の位置は変わらない
        assert_eq!(math.src_start(), Some(1));
        assert_eq!(math.display_source(), "$ x, $");
    }

    #[test]
    fn appends_trailing_punctuation_to_converted_latex() {
        let converted = convert_math("\\frac{a}{b}", MathSyntax::Latex).unwrap();
        let appended = converted.with_trailing(',').unwrap();
        assert_eq!(appended.as_str(), format!("{},", converted.as_str()));
        assert_eq!(appended.src_start(), None);
        let blank = typst("/* a */").unwrap();
        assert!(blank.blank);
        let appended = blank.with_trailing(',').unwrap();
        assert!(!appended.blank, "{appended:?}");
    }

    #[test]
    fn accepts_valid_math_and_trims_surrounding_whitespace() {
        let math = typst("  a^2 + b^2 = c^2\n").unwrap();
        assert_eq!(math.as_str(), "a^2 + b^2 = c^2");
        assert_eq!(math.inline_source(), "$a^2 + b^2 = c^2$");
        assert_eq!(math.display_source(), "$ a^2 + b^2 = c^2 $");

        // 構文は正しく、評価で失敗する式はここでは通す（文書全体の失敗の後で分離する。03 §2.1）
        for src in [
            "",
            "   ",
            "alp",
            "frac(1)",
            "sum_(k=1)^n k",
            "(a",
            "a \\ b",
            "\"$\" x",
            "x // コメント\n y",
            "x /* コメント */",
            "]",
            "[",
            "a\u{3000}b",
            "x)",
            // 閉じの `$` の前の `\` は `$` のエスケープになり、式は 1 つのまま
            "a \\$",
        ] {
            assert!(typst(src).is_ok(), "{src:?}: {:?}", typst(src));
        }
    }

    /// 埋め込んだ形を Typst がディスプレイの式として扱うか。
    fn is_block(source: &str) -> bool {
        typst_syntax::parse(source)
            .children()
            .find_map(typst_syntax::SyntaxNode::cast::<ast::Equation>)
            .is_some_and(ast::Equation::block)
    }

    #[test]
    fn keeps_display_form_of_blank_math_as_display() {
        // 空白とコメントだけの本体を `$ 本体 $` にすると、Typst はインラインの式として扱う
        assert!(!is_block("$  $"));
        assert!(!is_block("$ /* a */ $"));
        for src in ["", "   ", "/* a */", " /* a */ /* b */ "] {
            let math = typst(src).unwrap();
            assert_eq!(math.display_source(), "$ \"\" $", "{src:?}");
            assert!(is_block(&math.display_source()), "{src:?}");
            // 本体とインラインの形は変えない
            assert_eq!(math.as_str(), src.trim(), "{src:?}");
            assert_eq!(math.inline_source(), format!("${}$", src.trim()), "{src:?}");
        }
        // 中身のある式は、そのままディスプレイの式になる
        for src in ["x", "/* a */ x", "\"\"", "x // c\n y"] {
            let math = typst(src).unwrap();
            assert_eq!(math.display_source(), format!("$ {src} $"), "{src:?}");
            assert!(is_block(&math.display_source()), "{src:?}");
        }
    }

    #[test]
    fn rejects_math_closed_by_dollar() {
        assert_eq!(error_kind("a$ b $c"), MathErrorKind::NotSingleEquation);
        // 閉じの `$` の位置を `src` の中で指す
        let error = typst("  a$ b $c").unwrap_err();
        assert_eq!(error.range, Some(3..4));

        for src in ["a$", "$", "a$b"] {
            assert!(
                matches!(error_kind(src), MathErrorKind::Syntax { .. }),
                "{src:?}"
            );
        }
    }

    #[test]
    fn rejects_math_whose_closing_dollar_is_hidden_by_comment() {
        for src in ["x // コメント", "x /* コメント", "x\n// コメント"] {
            assert!(
                matches!(error_kind(src), MathErrorKind::Syntax { .. }),
                "{src:?}"
            );
        }
    }

    #[test]
    fn rejects_hash_in_typst_math() {
        let error = typst(r#" #panic("x")"#).unwrap_err();
        assert_eq!(error.kind, MathErrorKind::CodeNotAllowed);
        assert_eq!(error.range, Some(1..2));

        for src in [
            "#read(\"a.typ\")",
            "x + #eval(\"1\")",
            "frac(#1, 2)",
            "#x",
            "#(1)",
        ] {
            assert_eq!(error_kind(src), MathErrorKind::CodeNotAllowed, "{src:?}");
        }
        // 文字列やエスケープの中の `#` はコードではない
        assert!(typst("\"#\" + \\#").is_ok());
    }

    #[test]
    fn rejects_std_module_in_typst_math() {
        // `std` は `#` を書かずに標準ライブラリの任意の関数に届く（`std.eval` など）
        let error = typst(r#" std.eval("1 + 1")"#).unwrap_err();
        assert_eq!(error.kind, MathErrorKind::CodeNotAllowed);
        assert_eq!(error.range, Some(1..4));

        for src in [
            r#"std.read("/main.typ")"#,
            r#"std.panic("x")"#,
            r#"std.eval("[*a*]", mode: "markup")"#,
            r#"std.image("assets/x.png")"#,
            "std",
            "x_std",
            // 下付きの `dev` の土台の `std` も名前として解決される
            "std_dev",
            "x.std",
            // フィールドの `std` は名前として解決しないが、区別せずに落とす
            "ab.std",
            "upright(std)",
            "frac(1, std.sys)",
            // 構文の誤りがあっても `std` を先に見つける
            "std.eval(",
        ] {
            assert_eq!(error_kind(src), MathErrorKind::CodeNotAllowed, "{src:?}");
        }
        // 文字列・1 文字ずつの変数・`std` を含む別の名前はコードではない
        for src in [
            "\"std\"",
            "s t d",
            "op(\"std\")",
            "stdev",
            "x_\"std\"",
            "s td",
        ] {
            assert!(typst(src).is_ok(), "{src:?}: {:?}", typst(src));
        }
    }

    #[test]
    fn rejects_trailing_hash_as_code() {
        // 末尾の `#` は閉じの `$` を食って構文の誤りにもなるが、`#` を使えないことを先に伝える
        for (src, range) in [("a #", 2..3), ("x#", 1..2), ("#", 0..1), (" # ", 1..2)] {
            let error = typst(src).unwrap_err();
            assert_eq!(error.kind, MathErrorKind::CodeNotAllowed, "{src:?}");
            assert_eq!(error.range, Some(range), "{src:?}");
        }
    }

    #[test]
    fn points_errors_outside_body_at_end_of_body() {
        // 末尾の `\` は閉じの `$` のエスケープになる。誤りは開きの `$` を指すので、本体の末尾を指す
        for (src, end) in [(r"x\", 2), (r" a \ ", 4), ("x // c", 6), ("x /* c", 6)] {
            let error = typst(src).unwrap_err();
            assert!(
                matches!(error.kind, MathErrorKind::Syntax { .. }),
                "{src:?}: {error:?}"
            );
            assert_eq!(error.range, Some(end..end), "{src:?}");
        }
        // ディスプレイなら正しい行末の `\` も、インラインの形で落ちる（03 §2.7）
        assert!(typst(r"a \").is_err());
        assert!(typst(r"a \ b").is_ok());
        assert!(typst(r"a \\").is_ok());
    }

    #[test]
    fn points_syntax_errors_into_src_when_possible() {
        // 前の空白の分だけずらして `src` の中を指す
        let error = typst(r"  x \u{110000}").unwrap_err();
        assert_eq!(
            error.kind,
            MathErrorKind::Syntax {
                message: "invalid Unicode codepoint: 110000".into()
            }
        );
        assert_eq!(error.range, Some(4..14));
        // 本体の末尾の幅の無い範囲
        assert_eq!(typst("a_ ").unwrap_err().range, Some(2..2));
    }

    #[test]
    fn takes_message_and_range_from_the_same_error() {
        // 誤りが 2 つあるとき、メッセージと範囲はどちらも最初の誤りから取る
        let error = typst(r"\u{110000} \u{zz}").unwrap_err();
        assert_eq!(
            error.kind,
            MathErrorKind::Syntax {
                message: "invalid Unicode codepoint: 110000".into()
            }
        );
        assert_eq!(error.range, Some(0..10));
    }

    #[test]
    fn math_error_is_std_error() {
        fn assert_error<E: std::error::Error>(_: &E) {}
        let error = typst("a$ b $c").unwrap_err();
        assert_error(&error);
        assert_eq!(error.to_string(), "数式の途中に $ があります");
    }

    fn latex(src: &str) -> Result<TypstMath, MathError> {
        convert_math(src, MathSyntax::Latex)
    }

    fn latex_error(src: &str) -> MathError {
        latex(src).expect_err(src)
    }

    #[test]
    fn converts_latex_and_latex_gui_the_same_way() {
        for syntax in [MathSyntax::Latex, MathSyntax::LatexGui] {
            let math = convert_math(r"  \frac{a}{b} + \sqrt{x}  ", syntax).unwrap();
            assert_eq!(math.as_str(), "a/b + sqrt(x)");
            assert_eq!(math.inline_source(), "$a/b + sqrt(x)$");
            assert_eq!(math.display_source(), "$ a/b + sqrt(x) $");
        }
        // 空の式は、`typst` の空の式と同じにディスプレイの形が変わる
        assert_eq!(latex("").unwrap().display_source(), BLANK_DISPLAY);
        assert_eq!(latex("  ").unwrap().inline_source(), "$$");
    }

    #[test]
    fn allows_the_calls_the_converter_emits_for_formatting() {
        // 許可リスト（ALLOWED_CALLS）の関数と、普通の引数だけの呼び出し
        for src in [
            r"\text{速度}",
            r"v = \text{ if } x",
            r"\underline{x}",
            r"\hspace{1em}",
            r"\hspace{-1em}",
            r"\boxed{x}",
            r"\textcolor{red}{x}",
            r"\phantom{x}",
            r"\hspace{1000pt}",
            // 括弧の無い行列は `mat(delim: #none, ..)` になる
            r"\begin{matrix} a & b \\ c & d \end{matrix}",
            r"\begin{array}{cc} a & b \end{array}",
            r"\begin{smallmatrix} a \end{smallmatrix}",
        ] {
            let math = latex(src).unwrap_or_else(|error| panic!("{src}: {error:?}"));
            assert!(math.as_str().contains('#'), "{src} => {}", math.as_str());
        }
    }

    #[test]
    fn rejects_code_in_converted_math() {
        // 許可リストに無い関数。外部ファイルを読む `#image` など
        for src in [
            r"\includegraphics{x.png}",
            r"\includegraphics{../../secret.png}",
            r"\href{http://a}{x}",
            r"\url{http://a}",
        ] {
            assert_eq!(
                latex_error(src).kind,
                MathErrorKind::LatexNotAllowed,
                "{src}"
            );
        }
        // `\text` の中身は素通しになる。入れ子の `#` は許可リストの外
        for src in [
            r"\text{#panic(1)}",
            r"\text{#eval(1)}",
            r"\text{a #read(1) b}",
            r"\text{#std.eval(1)}",
        ] {
            assert_eq!(
                latex_error(src).kind,
                MathErrorKind::LatexNotAllowed,
                "{src}"
            );
        }
        // 許可リストの関数でも、引数にコードを書けるものは許さない（実測: `#text(fill: panic(1))[y]` になる）
        for src in [
            r"\textcolor{panic(1)}{y}",
            r"\textcolor{eval(1)}{y}",
            r"\hspace{panic(1)}",
            r"\hspace{read(1)}",
        ] {
            assert_eq!(
                latex_error(src).kind,
                MathErrorKind::LatexNotAllowed,
                "{src}"
            );
        }
        // 極端な数の引数（Typst のレイアウトが panic する）
        for src in [
            r"\hspace{1e308pt}",
            r"\hspace{1001pt}",
            r"\hspace{-1e308pt}",
            r"\hspace{1e400pt}",
            r"\text{#none #1e308}",
        ] {
            assert_eq!(
                latex_error(src).kind,
                MathErrorKind::LatexNotAllowed,
                "{src}"
            );
        }
        // リテラルを許しても、その後ろの呼び出しは許さない
        assert_eq!(
            latex_error(r"\text{#none#panic(1)}").kind,
            MathErrorKind::LatexNotAllowed
        );
        // 手書きの Typst と同じく、`std` も使えない
        assert_eq!(
            latex_error(r"\textcolor{std.eval}{y}").kind,
            MathErrorKind::LatexNotAllowed
        );
    }

    #[test]
    fn rejects_converter_errors_and_comments() {
        // `}` だけの式は `/* LaTeX Error: } */` になり、そのままだと内容が黙って消える
        assert_eq!(latex_error("}").kind, MathErrorKind::ConversionFailed);
        assert_eq!(latex_error("a } b").kind, MathErrorKind::ConversionFailed);
        // ユーザーの文字列がコメントになる式も同じ
        assert_eq!(
            latex_error(r"\text{//}").kind,
            MathErrorKind::ConversionFailed
        );
    }

    #[test]
    fn latex_errors_have_no_range() {
        // 変換の後の Typst の位置は、`src` の位置にならない
        for src in [r"\text{#panic(1)}", "}", r"\over", &"{".repeat(1000)] {
            assert_eq!(latex_error(src).range, None, "{src}");
        }
    }

    #[test]
    fn rejects_too_complex_and_unsupported_latex() {
        assert_eq!(
            latex_error(&format!("{}x{}", "{".repeat(3000), "}".repeat(3000))).kind,
            MathErrorKind::TooComplex
        );
        assert_eq!(
            latex_error(r"{a \over b}").kind,
            MathErrorKind::UnsupportedCommand {
                command: "over".to_owned()
            }
        );
        assert_eq!(
            latex_error(r"\newcommand{\R}{\mathbb{R}} \R").kind,
            MathErrorKind::UnsupportedCommand {
                command: "newcommand".to_owned()
            }
        );
    }

    #[test]
    fn latex_error_messages_are_for_users() {
        assert_eq!(
            latex_error(r"a \over b").to_string(),
            "この LaTeX の命令は使えません: \\over"
        );
        assert_eq!(
            latex_error(&"{".repeat(1000)).to_string(),
            "数式が複雑すぎます（長すぎるか、入れ子が深すぎます）"
        );
    }

    #[test]
    fn latex_goes_through_the_same_syntax_checks_as_typst() {
        // 変換器が構文の正しい出力を返しても、埋め込める形かどうかを `typst` と同じ検査で確かめる
        for src in [
            r"\frac{a}{b}",
            r"x^2 + y^2 = z^2",
            r"\sum_{i=1}^{n} i",
            r"\begin{pmatrix} a & b \\ c & d \end{pmatrix}",
        ] {
            let math = latex(src).unwrap_or_else(|error| panic!("{src}: {error:?}"));
            // 埋め込んだ形を、`$` で閉じる 1 つの式として構文解析できる
            for embedded in [math.inline_source(), math.display_source()] {
                let root = typst_syntax::parse(&embedded);
                assert!(!root.diagnosis().errors, "{src} => {embedded}");
            }
        }
    }
}
