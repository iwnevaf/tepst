// 初版: Claude Code / claude-sonnet-5-5 / 2026-11-09 (#110)

//! LaTeX の式を Typst の数式に変換する（`docs/03_rust_engine.md` §2.1、ADR-0004）。
//!
//! **変換器（Tylax）の呼び出しはこのファイルだけに置く。** 変換器を差し替えるときは、このファイルだけを
//! 書き換える（ADR-0004）。変換結果の検査（`#` の許可リスト・コメント）は `math.rs` が行う。
//!
//! Tylax は入力の長さや入れ子を制限せず、不完全な入力で panic することもある。そこで変換の前に、次の 3 段で
//! 入力を絞る。どの数値も、1 MiB のスレッド（Windows のメインスレッドや WASM の既定のスタックの大きさ）で、
//! 最適化なしのビルド（スタックの消費が最も大きい）でも変換器が落ちないことを実測して決めた
//! （測定の手順と結果は PR の本文に書く）。
//!
//! 1. **字句の検査**（[`scan`]）。再帰を使わず 1 回走査するので、どんな入力でも安全である。
//!    - 長さと、入れ子を作る記号（`{ [ ^ _ \ '`）の個数に上限をかける。木の深さは、この個数の約 3 倍を
//!      超えない（`\frac` 1 個で 3 段）ので、次の構文解析は安全になる。構文解析そのものも、木が約 2000 段で
//!      スタックを使い切る（`{` を 3000 段重ねた入力で落ちる）。長さの上限の理由は [`MAX_BYTES`]。
//!    - 使えない命令を弾く（[`unsupported_command`]）。
//!      - 中置の命令（`\over`・`\atop`・`\choose` など）。`_^\atop` のような入力で構文解析が panic する。
//!      - マクロ・演算子・環境の定義（`\newcommand`・`\def` など）。変換器は、マクロの展開を無効にしても
//!        `\newcommand` の定義を展開する（`\newcommand{\foo}{y} \foo` は `y`）。展開は 2 の木の深さの検査の外で
//!        入れ子を作りうる。マクロは Phase 3 で文書の設定から展開する（06 §2.2）ので、Phase 1 では使えない。
//!      - 括弧を黙って消す大きさの命令（`\bigl(`・`\middle|`・`\big[` など）。変換器（0.3.8）の不具合で、
//!        `f\bigl(g(x)\bigr)` は `f g (x)` になり、式の意味が変わる。黙って意味を変えるより誤りとして示す。
//!        前処理では補わない（iwnevaf 決定 / 2026-11-09 / 会話。03 §2.7）。
//! 2. **木の深さの検査**。構文解析の結果の木の深さに上限をかける。変換器の再帰が使うスタックは、
//!    `{` だけの入れ子より `\frac{1}{..}` や `\mathrm{..}` の入れ子のほうがずっと大きい（段あたり 10 倍以上）
//!    ので、字句の入れ子の深さではなく木の深さで測る。
//! 3. **panic を捕まえる**（[`std::panic::catch_unwind`]）。1 と 2 で防げなかった panic を、その式だけの誤りに
//!    する。WASM（`wasm32-unknown-unknown`）では panic は abort で、捕まえられない（Web 版は Phase 2 で、
//!    Worker の再起動などで扱う。03 §2.1）。
//!
//! マクロの展開（`\newcommand`・`\def` など）は、変換器の既定では有効だが、展開が入力の外で入れ子を作る
//! （`\def` を 100 個つなぐだけで、字句の入れ子なしに変換器がスタックを使い切る）ので、無効にしている。

use std::panic::{AssertUnwindSafe, catch_unwind};

use mitex_parser::syntax::SyntaxNode;
use mitex_parser::{ArgShape, CommandSpecItem};
use tylax::L2TOptions;
use tylax::core::latex2typst::context::MERGED_SPEC;

/// 入力の長さの上限（バイト）。
///
/// 構文解析は、区切りの無い字句（`aaaa…`・空白の連続・`a+a+a+…` など）の長さに比例して再帰する。最適化なしの
/// ビルドは 1 文字あたり約 340 バイトのスタックを使い、1 MiB のスレッドでは約 3000 字で落ちる（リリースビルドは
/// 180 万字でも落ちない）。デバッグビルドとリリースビルドで結果を変えないために、上限は 1 つにして、2 MiB の
/// スレッド（`cargo test` と Tauri の開発用のビルド）で安全な大きさにする。実用の式（数百バイト）には十分で、
/// 超える式は Typst で書ける（`typst` の式には長さの上限は無い）。
const MAX_BYTES: usize = 4 * 1024;

/// 入れ子を作る記号（`{ [ ^ _ \ '`）の個数の上限。
///
/// 木の深さはこの個数の約 3 倍までなので、構文解析（約 2000 段で落ちる）が安全な範囲に収まる。
/// 実用の式（長い数式でも数十個）より十分に大きい。
const MAX_STRUCTURE_SYMBOLS: usize = 400;

/// 構文解析の結果の木の深さの上限。
///
/// 変換器は、深さ約 60 の木で 1 MiB のスタックを使い切った（最適化なしのビルド）。その約半分にする。
/// `\frac` を約 10 段入れ子にできる（`\frac{1}{..}` は 1 段で木が 3 段深くなる）。
const MAX_TREE_DEPTH: usize = 32;

/// 変換の誤り。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LatexError {
    /// 長すぎるか、入れ子が深すぎる。
    TooComplex,
    /// 使えない命令（`\` を除いた名前）。
    UnsupportedCommand(String),
    /// 変換器が panic した。
    Panicked,
}

/// LaTeX の式を Typst の数式（`$` を含まない本体）に変換する。
///
/// 結果は検査していない。埋め込んでよいかは `math.rs` が検査する。
pub(crate) fn to_typst(src: &str) -> Result<String, LatexError> {
    scan(src)?;
    // 変換器は panic することがある（不完全な入力）。式の誤りとして扱い、プロセスを落とさない
    catch_unwind(AssertUnwindSafe(|| {
        let tree = mitex_parser::parse(src, MERGED_SPEC.clone());
        if is_too_deep(&tree) {
            return Err(LatexError::TooComplex);
        }
        // マクロの展開は無効にする（モジュールの説明）
        let options = L2TOptions {
            expand_macros: false,
            ..L2TOptions::default()
        };
        Ok(tylax::latex_to_typst_with_options(src, &options))
    }))
    .unwrap_or(Err(LatexError::Panicked))
}

/// 字句の検査（モジュールの説明の 1）。
fn scan(src: &str) -> Result<(), LatexError> {
    if src.len() > MAX_BYTES {
        return Err(LatexError::TooComplex);
    }
    let bytes = src.as_bytes();
    let mut symbols = 0_usize;
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => {
                symbols += 1;
                if bytes.get(index + 1).is_some_and(u8::is_ascii_alphabetic) {
                    // 命令の名前（ASCII の英字の並び）。`\\newcommand` は、`\\` の後ろの普通の文字なので
                    // 命令ではない（下の `else` で 2 バイト読み飛ばす）
                    let start = index + 1;
                    let end = bytes[start..]
                        .iter()
                        .position(|byte| !byte.is_ascii_alphabetic())
                        .map_or(bytes.len(), |length| start + length);
                    // 名前は ASCII だけなので、`start..end` は文字の境界に当たる
                    let name = &src[start..end];
                    if unsupported_command(name, &bytes[end..]) {
                        return Err(LatexError::UnsupportedCommand(name.to_owned()));
                    }
                    index = end;
                } else {
                    // 制御記号（`\\`・`\{` など）。次の 1 バイトまでが 1 つの記号
                    index += 2;
                }
            }
            b'{' | b'[' | b'^' | b'_' | b'\'' => {
                symbols += 1;
                index += 1;
            }
            _ => index += 1,
        }
        if symbols > MAX_STRUCTURE_SYMBOLS {
            return Err(LatexError::TooComplex);
        }
    }
    Ok(())
}

/// Phase 1 で使えない命令か。`rest` は命令の名前の直後からの入力。
///
/// - マクロ・演算子・環境の定義。Tylax と mitex-parser が定義として扱う命令の和集合。
/// - 中置の命令（`\over` など）。mitex-parser の仕様が中置としているものを、一覧を手で書かずに引く。
/// - 括弧を黙って消す大きさの命令。`l`・`r` の付く形と `\middle` は、どの区切り記号も消す。付かない形と `m` の付く
///   形は `[`・`]` だけを消す（`\big(` は残る。実測、Tylax 0.3.8）。
fn unsupported_command(name: &str, rest: &[u8]) -> bool {
    const DEFINITIONS: &[&str] = &[
        "newcommand",
        "renewcommand",
        "providecommand",
        "DeclareRobustCommand",
        "NewDocumentCommand",
        "RenewDocumentCommand",
        "ProvideDocumentCommand",
        "DeclareDocumentCommand",
        "newenvironment",
        "renewenvironment",
        "NewDocumentEnvironment",
        "RenewDocumentEnvironment",
        "DeclareMathOperator",
        "def",
        "edef",
        "gdef",
        "xdef",
        "let",
        "futurelet",
        "newif",
    ];
    const DROPS_ANY_DELIMITER: &[&str] = &[
        "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "Biggl", "Biggr", "middle",
    ];
    const DROPS_BRACKETS: &[&str] = &[
        "big", "Big", "bigg", "Bigg", "bigm", "Bigm", "biggm", "Biggm",
    ];
    let next_is_bracket = || {
        rest.iter()
            .find(|byte| !byte.is_ascii_whitespace())
            .is_some_and(|byte| matches!(byte, b'[' | b']'))
    };
    DEFINITIONS.contains(&name)
        || DROPS_ANY_DELIMITER.contains(&name)
        || (DROPS_BRACKETS.contains(&name) && next_is_bracket())
        || matches!(
            MERGED_SPEC.get(name),
            Some(CommandSpecItem::Cmd(shape)) if matches!(shape.args, ArgShape::InfixGreedy)
        )
}

/// 木の深さが [`MAX_TREE_DEPTH`] を超えるか。
///
/// 木をたどる再帰は使わない（`SyntaxNode::ancestors` は親をたどるだけ）。各ノードで上限までしかたどらないので、
/// 計算量は（ノードの数）×（上限）になる。
fn is_too_deep(tree: &SyntaxNode) -> bool {
    tree.descendants()
        .any(|node| node.ancestors().nth(MAX_TREE_DEPTH).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn convert(src: &str) -> Result<String, LatexError> {
        to_typst(src)
    }

    #[test]
    fn converts_common_math() {
        assert_eq!(convert(r"\frac{a}{b}").unwrap(), "a/b");
        assert_eq!(convert(r"\sqrt{x}").unwrap(), "sqrt(x)");
        assert_eq!(convert(r"x^2 + y_i").unwrap(), "x^(2) + y_(i)");
        assert_eq!(convert("").unwrap(), "");
    }

    #[test]
    fn rejects_definitions_and_infix_commands() {
        // 中置の命令は構文解析が panic する（`_^\atop` は実測の最小の形）。定義の命令は、展開が木の深さの検査を
        // すり抜けうる。変換器に渡す前に弾く
        for (src, name) in [
            (r"\newcommand{x}{y}", "newcommand"),
            (r"\def\a{b} \a", "def"),
            (r"\let\a=b", "let"),
            (r"\DeclareMathOperator{\foo}{foo}", "DeclareMathOperator"),
            (r"a \over b", "over"),
            (r"{a \atop b}", "atop"),
            (r"{n \choose k}", "choose"),
            (r"_^\atop", "atop"),
            (r"{a \brace b}", "brace"),
            (r"{a \brack b}", "brack"),
            // 括弧を黙って消す大きさの命令（`f\bigl(g(x)\bigr)` は `f g (x)` になる）
            (r"f\bigl(g(x)\bigr)", "bigl"),
            (r"\Biggr)", "Biggr"),
            (r"\left( a \middle| b \right)", "middle"),
            (r"\big[ y \big]", "big"),
            (r"\Bigm ]", "Bigm"),
        ] {
            assert_eq!(
                convert(src),
                Err(LatexError::UnsupportedCommand(name.to_owned())),
                "{src:?}"
            );
        }
    }

    #[test]
    fn does_not_mistake_other_text_for_those_commands() {
        // `\\` の後ろの文字や、名前が長い命令は別のもの
        assert!(convert(r"a \\newcommand b").is_ok());
        assert!(convert(r"\overline{x}").is_ok());
        assert!(convert(r"\overset{a}{=}").is_ok());
        assert!(convert(r"\letter").is_ok());
        assert!(convert(r"\define").is_ok());
        assert!(convert(r"\binom{n}{k}").is_ok());
        // `[`・`]` 以外の区切り記号なら、付かない形と `m` の付く形は括弧を残すので使える
        assert_eq!(convert(r"\big( x \big)").unwrap(), "(x)");
        assert!(convert(r"\Bigm| x").is_ok());
        assert!(convert(r"\bigcup_i A_i").is_ok());
    }

    #[test]
    fn rejects_inputs_that_are_too_long_or_too_nested() {
        // 上限ちょうどは通り、1 バイト超えると止まる（区切りのある並びにして、平坦な長い字句の再帰を避ける）
        assert!(convert(&"a ".repeat(MAX_BYTES / 2)).is_ok());
        assert_eq!(
            convert(&format!("{}a", "a ".repeat(MAX_BYTES / 2))),
            Err(LatexError::TooComplex)
        );
        // 区切りの無い長い字句でも、上限の長さなら 2 MiB のスレッドで落ちない（上限の理由は MAX_BYTES）
        let flat = std::thread::Builder::new()
            .stack_size(2 * 1024 * 1024)
            .spawn(|| {
                for unit in ["a", " ", "a+", "1", "ä", "あ"] {
                    let src = unit.repeat(MAX_BYTES / unit.len());
                    let _ = to_typst(&src);
                }
            })
            .unwrap()
            .join();
        assert!(flat.is_ok());
        // 構文解析が約 2000 段で落ちる入力は、字句の検査で止まる
        for depth in [MAX_STRUCTURE_SYMBOLS, 3000, 100_000] {
            let braces = format!("{}x{}", "{".repeat(depth), "}".repeat(depth));
            assert_eq!(
                convert(&braces),
                Err(LatexError::TooComplex),
                "{{ を {depth} 段"
            );
        }
        // 閉じない `{` や、`}` だけの並びでも同じ
        assert_eq!(convert(&"{".repeat(100_000)), Err(LatexError::TooComplex));
        assert_eq!(convert(&"^".repeat(100_000)), Err(LatexError::TooComplex));
    }

    #[test]
    fn rejects_deep_nesting_by_tree_depth_not_by_brace_depth() {
        // 木の深さの上限は、`{` の深さではなく木で測る。`\mathrm{` は 1 段で木が 3 段深くなり、
        // 変換器は約 20 段（木で 60）でスタックを使い切る
        let nested = |open: &str, close: &str, depth: usize| {
            format!("{}x{}", open.repeat(depth), close.repeat(depth))
        };
        assert_eq!(
            convert(&nested(r"\mathrm{", "}", 20)),
            Err(LatexError::TooComplex)
        );
        assert_eq!(
            convert(&nested(r"\frac{1}{", "}", 20)),
            Err(LatexError::TooComplex)
        );
        // `\frac1\frac1…`（括弧なしの連鎖）と `x^x^x…` も、木の深さで止まる
        assert_eq!(
            convert(&format!("{}x", r"\frac1".repeat(40))),
            Err(LatexError::TooComplex)
        );
        assert_eq!(
            convert(&format!("x{}", "^x".repeat(100))),
            Err(LatexError::TooComplex)
        );
        // 実用の深さは通る
        assert!(convert(&nested(r"\frac{1}{", "}", 5)).is_ok());
        assert!(convert(&nested(r"\sqrt{", "}", 8)).is_ok());
    }

    #[test]
    fn deep_inputs_do_not_overflow_a_small_stack() {
        // 最適化なしのビルドで、1 MiB のスレッドでも落ちない（モジュールの説明）。落ちるとテスト全体が異常終了する
        let result = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut kinds = 0;
                for (open, close) in [
                    ("{", "}"),
                    (r"\mathrm{", "}"),
                    (r"\frac{1}{", "}"),
                    (r"\frac1", ""),
                    (r"\left(", r"\right)"),
                    (r"\begin{matrix}", r"\end{matrix}"),
                    (r"\sqrt[3]{", "}"),
                    (r"\operatorname{", "}"),
                    (r"\overset{a}{", "}"),
                    ("x^{", "}"),
                    ("x^", ""),
                    ("x'", ""),
                ] {
                    // 上限の手前（通る）と、上限の外（止まる）の両方を試す
                    for depth in [1, 4, 8, 10, 12, 16, 24, 48, 200, 1000, 5000] {
                        let src = format!("{}x{}", open.repeat(depth), close.repeat(depth));
                        let _ = to_typst(&src);
                    }
                    kinds += 1;
                }
                kinds
            })
            .unwrap()
            .join();
        assert_eq!(result.unwrap(), 12);
    }

    #[test]
    fn macro_expansion_cannot_bypass_the_limits() {
        // マクロの連鎖は、字句の入れ子なしに変換器の再帰を深くできる。定義の命令を弾くので変換されない
        let definitions = (1..=60)
            .map(|i| format!(r"\def\q{i}{{\mathrm{{\q{}}}}}", i - 1))
            .collect::<Vec<_>>()
            .concat();
        let src = format!(r"\def\q0{{x}}{definitions}");
        assert!(matches!(
            convert(&src),
            Err(LatexError::UnsupportedCommand(_))
        ));
    }

    #[test]
    fn panics_in_the_converter_become_errors() {
        // 字句の検査で防げない、構文解析が panic する入力（実測）。ネイティブでは式の誤りになる（WASM では捕まえられない）
        assert_eq!(convert(r"_^\limits"), Err(LatexError::Panicked));
        assert_eq!(convert(r"_^\nolimits"), Err(LatexError::Panicked));
    }

    #[test]
    fn incomplete_input_never_aborts_the_process() {
        // 入力途中の式（打っている最中に変換される）。エラーか、何らかの出力になるだけで、プロセスは落ちない。
        // 実測で、ランダムな入力の約 0.004% が構文解析を panic させた（`catch_unwind` で式の誤りになる）
        for src in [
            r"\frac{",
            r"\frac",
            r"\sqrt[",
            r"\left(",
            r"\right)",
            r"\begin{matrix}",
            r"\begin{matrix} a & b",
            r"\end{cases}",
            "}",
            "{",
            "^",
            "_",
            r"x^",
            r"^^\limits\left}]\begin",
            // 構文解析が panic する（実測）。ネイティブでは `catch_unwind` で式の誤りになる
            r"_^\limits",
            r"_^\nolimits",
            r"\\",
            r"\",
            "%",
            "$",
            "\u{3042}\u{3044}",
        ] {
            let _ = convert(src);
        }
    }
}
