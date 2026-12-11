// 初版: Claude Code / claude-opus-5-5 / 2026-11-09 (#110)

//! LaTeX の数式の標本（試作 S6 の標本。`fixtures/math/`）を、`convert_math` に通す。
//!
//! 変換器（Tylax）の出力をスナップショットで固定する。変換器の版を上げて出力が変わったら、ここで差分が出る
//! （ADR-0004 の「変換器の更新は fixtures で確かめる」）。差分は、`fixtures/math/*.tsv` の 3 列目（手書きの正解の
//! Typst）と見比べて確かめる。組版できることは `tepst-render` の `tests/latex_samples.rs` で確かめる。
//!
//! 標本の形式: 1 行に 1 つ、タブ区切りで `名前・LaTeX・手書きの正解の Typst`。

use std::path::PathBuf;

use tepst_convert::{MathErrorKind, convert_math};
use tepst_model::MathSyntax;

/// 標本の 1 行。
struct Sample {
    name: String,
    latex: String,
    expected_typst: String,
}

fn read_samples(file: &str) -> Vec<Sample> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/math")
        .join(file);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    text.lines()
        .filter(|line| !line.is_empty())
        .map(|line| {
            let columns: Vec<&str> = line.split('\t').collect();
            assert_eq!(columns.len(), 3, "{file}: 列の数が 3 でない: {line:?}");
            Sample {
                name: columns[0].to_owned(),
                latex: columns[1].to_owned(),
                expected_typst: columns[2].to_owned(),
            }
        })
        .collect()
}

/// 標本をすべて変換し、`名前 => 結果` の一覧にする。誤りは種類で書く。
fn convert_all(samples: &[Sample], syntax: MathSyntax) -> String {
    let mut out = String::new();
    for sample in samples {
        let result = match convert_math(&sample.latex, syntax) {
            Ok(math) => math.as_str().to_owned(),
            Err(error) => format!("ERROR {:?}", error.kind),
        };
        for part in [sample.name.as_str(), " => ", &result, "\n"] {
            out.push_str(part);
        }
    }
    out
}

#[test]
fn latex_samples() {
    let samples = read_samples("latex-samples.tsv");
    assert_eq!(samples.len(), 48);
    let out = convert_all(&samples, MathSyntax::Latex);
    // S6 では 48 件すべてが組版できた。検査で落ちるのは `big` だけ（`\Big[` は変換器が括弧を黙って消すので、
    // 使えない命令にしている。latex.rs の `unsupported_command`）
    let errors: Vec<&str> = out.lines().filter(|line| line.contains("ERROR")).collect();
    assert_eq!(
        errors,
        [r#"big => ERROR UnsupportedCommand { command: "Big" }"#]
    );
    insta::assert_snapshot!("latex_samples", out);
}

#[test]
fn latex_gui_samples() {
    let samples = read_samples("latex-gui-samples.tsv");
    assert_eq!(samples.len(), 12);
    let out = convert_all(&samples, MathSyntax::LatexGui);
    insta::assert_snapshot!("latex_gui_samples", out);
}

#[test]
fn handwritten_answers_pass_the_typst_route() {
    // 標本の正解（手書きの Typst）は、`typst` の式として同じ検査を通る。標本そのものの誤りを見つける。
    // ただし `#` を使う正解は、手書きの Typst では #77 で禁止しているので通らない（`\textcolor` と `\big` の 2 件。
    // LaTeX で書けば、変換結果の許可リストで組版できる）
    let mut uses_code = Vec::new();
    for file in ["latex-samples.tsv", "latex-gui-samples.tsv"] {
        for sample in read_samples(file) {
            match convert_math(&sample.expected_typst, MathSyntax::Typst) {
                Ok(_) => {}
                Err(error) if error.kind == MathErrorKind::CodeNotAllowed => {
                    uses_code.push(sample.name);
                }
                Err(error) => panic!("{file} {}: {:?}", sample.name, error.kind),
            }
        }
    }
    assert_eq!(uses_code, ["color", "big"]);
}
