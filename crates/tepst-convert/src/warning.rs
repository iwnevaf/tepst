// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#106)

//! 変換の警告（`docs/03_rust_engine.md` §2）。
//!
//! 変換は続けられるが、文書の一部を書かれたとおりに出せなかったことを表す。

use std::fmt;

use crate::math::MathError;
use crate::raw_typst::RawTypstError;

/// 変換の警告。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertWarning {
    /// 警告の種類。
    pub kind: ConvertWarningKind,
    /// 警告の元になったブロックの ID。ブロックそのもの（`id` を持つ場合）か、元のノードを含む最も内側のブロック。
    /// 文書の直下の `id` を持たない未知のブロックでは `None`。
    pub block_id: Option<String>,
}

/// 変換の警告の種類。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConvertWarningKind {
    /// 未知のノード（05 §2.1）。「未対応ノード」の枠として出した。
    UnknownNode {
        /// ノードの `type`。
        node_type: String,
    },
    /// 使えないプラグインのノード（06 §3.2）。「未対応ノード」の枠として出した。
    PluginUnavailable {
        /// プラグイン ID。
        plugin: String,
        /// プラグインの中でのノードの名前。
        node: String,
    },
    /// 誤った数式（03 §2.1）。「数式のエラー」の枠として出した。
    InvalidMath {
        /// 誤りの内容。範囲は数式の `src` の中の位置。
        error: MathError,
        /// 誤った数式の `id`（ADR-0011。03 §2.2）。`block_id` は、その式を含むいちばん内側のブロック
        /// （別行数式も、それを含む段落）である。
        math_id: String,
        /// 誤った式の `src`（文書に書かれたまま。前後の空白も除かない）。`error.range` はこの中の位置で、
        /// `tepst-render` が診断に載せるときに UTF-16 の範囲に直すために使う（03 §2.2・§2.3）。
        src: String,
    },
    /// `RawTypst` の `src` が、ブロックコメント・文字列・raw・数式を開いたまま終わる（#241。03 §2.5）。
    /// 後ろのブロックを飲み込むので、`src` を出さずに「`RawTypst` のエラー」の枠として出した。
    /// `block_id` は `RawTypst` のブロックの `id`。
    InvalidRawTypst {
        /// 誤りの内容。範囲は `src` の中の位置。
        error: RawTypstError,
        /// ブロックの `src`。`error.range` はこの中の位置で、`tepst-render` が診断に載せるときに UTF-16 の範囲に
        /// 直すために使う（03 §2.2・§2.3）。
        src: String,
    },
    /// リストの項目・引用・表のセル・プラグインの中身にある改ページ。Typst はこれをエラーにするので、出さなかった。
    PageBreakInContainer,
    /// 図の `width` が正の相対長（`"60%"`・`"100pt"` など）でない。`width` を指定せず元の大きさで出した。
    InvalidFigureWidth {
        /// 書かれていた `width` の値。
        width: String,
    },
    /// 図の `asset` が `assets/` の下のファイルパスでない。「未対応ノード」の枠と同じ形の枠として出し、
    /// `ConvertOutput::assets` には入れなかった。
    InvalidFigureAsset {
        /// 書かれていた `asset` の値。
        asset: String,
    },
    /// 知らないテンプレート（`settings.template`）。既定のテンプレートで出した。`block_id` は `None`。
    UnknownTemplate {
        /// 書かれていたテンプレートの名前。
        name: String,
    },
    /// 文書で指定されたフォント（`settings.text.font`）が無い。既定のフォントで出した（03 §3.3）。
    /// `block_id` は `None`。
    MissingFont {
        /// 無いフォントの名前（文書に書かれたまま）。
        name: String,
    },
}

impl fmt::Display for ConvertWarningKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownNode { node_type } => write!(f, "未対応のノードです: {node_type}"),
            Self::PluginUnavailable { plugin, node } => {
                write!(
                    f,
                    "プラグイン {plugin} が入っていないため、{node} を表示できません"
                )
            }
            Self::InvalidMath { error, .. } => fmt::Display::fmt(error, f),
            Self::InvalidRawTypst { error, .. } => fmt::Display::fmt(error, f),
            Self::PageBreakInContainer => {
                write!(f, "リストや引用などの中の改ページは出力できません")
            }
            Self::InvalidFigureWidth { width } => {
                write!(
                    f,
                    "図の幅 {width:?} が正しくないため、元の大きさで表示します"
                )
            }
            Self::InvalidFigureAsset { asset } => {
                write!(f, "図のパス {asset:?} が正しくないため、図を表示できません")
            }
            Self::UnknownTemplate { name } => {
                write!(
                    f,
                    "テンプレート {name:?} が無いため、既定のテンプレートで表示します"
                )
            }
            Self::MissingFont { name } => {
                write!(
                    f,
                    "フォント {name:?} が無いため、既定のフォントで表示します"
                )
            }
        }
    }
}

impl fmt::Display for ConvertWarning {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(&self.kind, f)
    }
}
