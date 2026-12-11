// 初版: Claude Code / claude-opus-5-5 / 2026-11-09 (#120)

//! エンジンの操作（プレビュー・`check`・PDF の出力・数式の描画）のオプションと結果の型（`docs/03_rust_engine.md` §3）。
//!
//! 3 バインディングと TS（ts-rs で生成）で同じ形にするため、ここに置く。
//! オプションは TS から JSON の文字列で渡り、[`load_options`] で読む。

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::error::{Diagnostic, TepstError};
use crate::node::MathSyntax;

/// 実行中の Tepst エンジンの版とビルド識別子（03 §5、#392・#397）。
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct EngineVersion {
    /// `tepst-render` crate の版（workspace の版）。
    pub version: String,
    /// ビルドの識別子（Git コミットハッシュの先頭 8 桁、追跡済みファイルに未コミット変更があれば `-dirty` 付き）。取得できない環境では `None`。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub build_id: Option<String>,
}

/// プレビューのオプション。
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct PreviewOptions {
    /// 呼び出し側の世代番号。結果にそのまま入れて返す。
    pub generation: u32,
    /// `true` なら、変わっていないページの SVG も返す。受け手が全ページを持っていない間に使う（03 §3.1）。
    pub is_full_refresh: bool,
}

/// プレビューの結果。
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct PreviewResult {
    /// [`PreviewOptions::generation`] をそのまま返す。
    pub generation: u32,
    /// 各ページ。コンパイルに失敗したら空で、受け手は前のページを保つ（03 §3）。
    pub pages: Vec<PageOut>,
    /// 変換の警告と、コンパイルのエラー・警告。
    pub diagnostics: Vec<Diagnostic>,
    /// 変換からページの出力までにかかった時間（ミリ秒）。時計を渡していないセッションでは 0。
    pub elapsed_ms: u32,
}

/// プレビューの 1 ページ。
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct PageOut {
    /// 0 から数えたページの番号。
    pub index: u32,
    /// ページの内容のハッシュ（16 進数）。同じセッションの中で、前回と比べるためだけに使う。
    /// ランタイムの間で同じ値になるとは限らない。
    pub hash: String,
    /// ページの SVG。前回のプレビューと同じページなら `None`（[`PreviewOptions::is_full_refresh`] のときは常に返す）。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub svg: Option<String>,
}

/// `check` のオプション。
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct CheckOptions {
    /// 呼び出し側の世代番号。結果にそのまま入れて返す。
    pub generation: u32,
}

/// `check` の結果。
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct CheckResult {
    /// [`CheckOptions::generation`] をそのまま返す。
    pub generation: u32,
    /// ページ数。コンパイルに失敗したら `None`。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub page_count: Option<u32>,
    /// 変換の警告と、コンパイルのエラー・警告。
    pub diagnostics: Vec<Diagnostic>,
    /// 変換からコンパイルまでにかかった時間（ミリ秒）。時計を渡していないセッションでは 0。
    pub elapsed_ms: u32,
    /// 組版で `AssetProvider` から読めた `assets/<ファイル名>`（名前順・重複なし。03 §3）。
    ///
    /// 図の画像のほか、`RawTypst` の `#image`・`read`・`json` などで読んだファイルや、文字列を組み立てたパスで
    /// 読んだものも含む。評価されなかった参照（`#if false { .. }` の中など）は含まない。
    /// コンパイルに失敗したとき、または書かれた内容の一部を枠にして組まなかったとき（誤った数式・閉じていない
    /// `RawTypst`・未知のノード・パスの誤った図など）は `None`。途中までの一覧や、枠にした内容が読むはずの
    /// ファイルが欠けた一覧を、使用中の全部と誤解させないため。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub used_assets: Option<Vec<String>>,
}

/// PDF の出力のオプション。
///
/// 今は項目が無い（`{}`）。PDF/A などの項目は、必要になったときに足す（03 §3.4）。
#[derive(Serialize, Deserialize, Debug, Clone, Copy, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct PdfOptions {}

/// 数式 1 つの描画の要求（03 §3.6、04 §3.2）。
///
/// 結果はこの値だけで決まる。キャッシュのキーはこの値の全体である（04 §3.2）。
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct MathRenderRequest {
    /// 数式のソース。文書の `src` のまま渡す（前後の空白を除くのはエンジン）。
    pub src: String,
    /// 数式の記法。
    pub syntax: MathSyntax,
    /// インラインかディスプレイか。
    pub mode: MathMode,
    /// 文書の設定のうち、数式の見た目に関わるもの。
    pub style: MathStyle,
}

/// 数式の組み方。文書の `math`（`display: false` / `display: true`）に当たる。
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub enum MathMode {
    /// 本文の行の中の式（`$..$`）。
    Inline,
    /// 独立した行の式（`$ .. $`）。
    Display,
}

/// 文書の設定のうち、数式の見た目に関わるもの（03 §3.6）。
///
/// どれも文書の `settings.text`（05 §2）の同じ名前の項目をそのまま入れる。
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct MathStyle {
    /// 本文のフォント名の並び（`settings.text.font`）。`\text` などの式の中の文字に効く。
    pub font: Vec<String>,
    /// 文字の大きさ（`settings.text.size`。`10.5pt` など）。式の大きさと、結果の pt の値に効く。
    pub size: String,
    /// 組版の言語（`settings.text.lang`）。式の中の文字の字形の選び方に効く。
    pub lang: String,
    /// 行と行の間の空き（`settings.text.leading`。`1.0em` など）。複数行の式（`\` で改行した式）の行の間隔に効く。
    pub leading: String,
}

/// 数式 1 つの描画の結果（03 §3.6、04 §3.2）。
///
/// 式の誤りは `Failed` で返し、`Err` にしない。
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub enum MathRenderResult {
    /// 描画できた。
    Rendered {
        /// 式の SVG。背景は透明。
        svg: String,
        /// SVG の幅（pt）。
        width_pt: f64,
        /// SVG の高さ（pt）。
        height_pt: f64,
        /// SVG の上端からベースラインまでの距離（pt）。本文の行に揃えるのに使う。ディスプレイの式では、式の最後の行の
        /// ベースライン（中身の無い式は下端。03 §3.6）。
        baseline_pt: f64,
    },
    /// 式に誤りがあり、描画できなかった。
    Failed {
        /// 誤りの診断。`range` は `src` の中の UTF-16 の範囲で、`src` を指せないときは無い。
        diagnostics: Vec<Diagnostic>,
    },
}

/// 数式 1 つの書き方の検査の要求（`EngineApi.checkMath`。03 §2.7、04 §4.4。ADR-0011）。
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct MathCheckRequest {
    /// 数式のソース。文書の `src` のまま渡す（前後の空白を除くのはエンジン）。
    pub src: String,
    /// 数式の記法。
    pub syntax: MathSyntax,
}

/// 数式の書き方の誤りの種類（`tepst_convert::MathErrorKind` のうち、`convert_math` が返すもの。03 §2.7）。
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub enum MathErrorCode {
    /// Typst の構文の誤り。
    Syntax,
    /// 式の途中の `$` で式が閉じ、1 つの式にならない。
    NotSingleEquation,
    /// 手書きの Typst の式に `#` か `std` がある。
    CodeNotAllowed,
    /// LaTeX の式を変換した結果に、使ってよいもの以外のコードの実行がある。
    LatexNotAllowed,
    /// LaTeX の式が複雑すぎる。
    TooComplex,
    /// 使えない LaTeX の命令。
    UnsupportedCommand,
    /// LaTeX を変換できなかった。
    ConversionFailed,
}

/// 数式 1 つの書き方の検査の結果（03 §2.7）。コンパイルはしないので、組版のときの誤り（未定義の名前など）は
/// 含まない（ADR-0011 の決定 7）。
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub enum MathCheckResult {
    /// 書き方に誤りが無い。
    Valid,
    /// 書き方に誤りがある。
    Invalid {
        /// 誤りの種類。
        kind: MathErrorCode,
        /// 開発者向けの診断（03 §2.7）。画面には `kind` から翻訳した文を出す。
        message: String,
        /// 誤りの場所。`src` の中の UTF-16 の範囲。`src` を指せない誤り（LaTeX の式など）では無い。
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts-export", ts(optional))]
        range: Option<std::ops::Range<usize>>,
    },
}

/// TS から JSON の文字列で渡ったオプション（[`PreviewOptions`] など）を読む。
///
/// # Errors
///
/// JSON が壊れているか、型に合わないときは `TepstError::Internal` を返す。
/// オプションはユーザーの入力ではなく、呼び出し側（TS）の誤りなので、文書の誤り（`InvalidDocument`）と分ける。
pub fn load_options<T: DeserializeOwned>(json: &str) -> Result<T, TepstError> {
    serde_json::from_str(json).map_err(|error| TepstError::Internal {
        message: format!("オプションの形式が正しくありません: {error}"),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn serializes_math_check_in_camel_case() {
        let request: MathCheckRequest =
            load_options(r#"{"src":"x,","syntax":"latex-gui"}"#).unwrap();
        assert_eq!(request.syntax, MathSyntax::LatexGui);
        assert_eq!(
            serde_json::to_value(MathCheckResult::Valid).unwrap(),
            json!({ "type": "valid" })
        );
        let invalid = MathCheckResult::Invalid {
            kind: MathErrorCode::NotSingleEquation,
            message: "m".into(),
            range: Some(1..2),
        };
        assert_eq!(
            serde_json::to_value(invalid).unwrap(),
            json!({
                "type": "invalid",
                "kind": "notSingleEquation",
                "message": "m",
                "range": { "start": 1, "end": 2 }
            })
        );
        let latex = MathCheckResult::Invalid {
            kind: MathErrorCode::UnsupportedCommand,
            message: "m".into(),
            range: None,
        };
        assert_eq!(
            serde_json::to_value(latex).unwrap(),
            json!({ "type": "invalid", "kind": "unsupportedCommand", "message": "m" })
        );
    }

    #[test]
    fn loads_options_from_camel_case_json() {
        let preview: PreviewOptions =
            load_options(r#"{"generation":3,"isFullRefresh":true}"#).unwrap();
        assert_eq!(
            preview,
            PreviewOptions {
                generation: 3,
                is_full_refresh: true
            }
        );
        let check: CheckOptions = load_options(r#"{"generation":4}"#).unwrap();
        assert_eq!(check.generation, 4);
        let _: PdfOptions = load_options("{}").unwrap();
    }

    #[test]
    fn rejects_broken_or_unknown_options_as_internal_error() {
        for json in [
            "",
            "{}",
            r#"{"generation":-1}"#,
            r#"{"generation":1,"extra":true}"#,
        ] {
            let error = load_options::<CheckOptions>(json).unwrap_err();
            assert!(matches!(error, TepstError::Internal { .. }), "{json}");
        }
        assert!(load_options::<PdfOptions>(r#"{"standard":"a-2b"}"#).is_err());
    }

    #[test]
    fn serializes_results_in_camel_case_and_omits_none() {
        let preview = PreviewResult {
            generation: 1,
            pages: vec![
                PageOut {
                    index: 0,
                    hash: "ab".into(),
                    svg: Some("<svg/>".into()),
                },
                PageOut {
                    index: 1,
                    hash: "cd".into(),
                    svg: None,
                },
            ],
            diagnostics: vec![],
            elapsed_ms: 5,
        };
        assert_eq!(
            serde_json::to_value(&preview).unwrap(),
            json!({
                "generation": 1,
                "pages": [
                    { "index": 0, "hash": "ab", "svg": "<svg/>" },
                    { "index": 1, "hash": "cd" }
                ],
                "diagnostics": [],
                "elapsedMs": 5
            })
        );
        let check = CheckResult {
            generation: 2,
            page_count: None,
            diagnostics: vec![],
            elapsed_ms: 0,
            used_assets: None,
        };
        assert_eq!(
            serde_json::to_value(&check).unwrap(),
            json!({ "generation": 2, "diagnostics": [], "elapsedMs": 0 })
        );
        // 成功したら usedAssets が載る
        let check = CheckResult {
            generation: 3,
            page_count: Some(1),
            diagnostics: vec![],
            elapsed_ms: 0,
            used_assets: Some(vec!["assets/a.png".into()]),
        };
        assert_eq!(
            serde_json::to_value(&check).unwrap(),
            json!({
                "generation": 3,
                "pageCount": 1,
                "diagnostics": [],
                "elapsedMs": 0,
                "usedAssets": ["assets/a.png"]
            })
        );
    }

    #[test]
    fn loads_math_render_request_and_serializes_result_in_camel_case() {
        let request: MathRenderRequest = load_options(
            r#"{"src":"x^2","syntax":"latex-gui","mode":"display","style":{"font":["A"],"size":"11pt","lang":"en","leading":"1.0em"}}"#,
        )
        .unwrap();
        assert_eq!(
            request,
            MathRenderRequest {
                src: "x^2".into(),
                syntax: MathSyntax::LatexGui,
                mode: MathMode::Display,
                style: MathStyle {
                    font: vec!["A".into()],
                    size: "11pt".into(),
                    lang: "en".into(),
                    leading: "1.0em".into(),
                },
            }
        );
        // 知らない項目は呼び出し側の誤り
        assert!(
            load_options::<MathRenderRequest>(
                r#"{"src":"x","syntax":"typst","mode":"inline","style":{"font":[],"size":"11pt","lang":"en","leading":"1.0em","color":"red"}}"#
            )
            .is_err()
        );
        // `leading` は省けない（#266。古い呼び出し側の要求を黙って既定の行間で組まない）
        assert!(
            load_options::<MathRenderRequest>(
                r#"{"src":"x","syntax":"typst","mode":"inline","style":{"font":[],"size":"11pt","lang":"en"}}"#
            )
            .is_err()
        );

        let rendered = MathRenderResult::Rendered {
            svg: "<svg/>".into(),
            width_pt: 1.5,
            height_pt: 2.0,
            baseline_pt: 1.25,
        };
        assert_eq!(
            serde_json::to_value(&rendered).unwrap(),
            json!({ "type": "rendered", "svg": "<svg/>", "widthPt": 1.5, "heightPt": 2.0, "baselinePt": 1.25 })
        );
        let failed = MathRenderResult::Failed {
            diagnostics: vec![],
        };
        assert_eq!(
            serde_json::to_value(&failed).unwrap(),
            json!({ "type": "failed", "diagnostics": [] })
        );
    }

    #[test]
    fn serializes_engine_version_in_camel_case_and_omits_none_build_id() {
        let with_id = EngineVersion {
            version: "1.0.0-alpha.0".into(),
            build_id: Some("a1b2c3d4-dirty".into()),
        };
        assert_eq!(
            serde_json::to_value(&with_id).unwrap(),
            json!({ "version": "1.0.0-alpha.0", "buildId": "a1b2c3d4-dirty" })
        );

        let without_id = EngineVersion {
            version: "1.0.0-alpha.0".into(),
            build_id: None,
        };
        assert_eq!(
            serde_json::to_value(&without_id).unwrap(),
            json!({ "version": "1.0.0-alpha.0" })
        );
    }
}
