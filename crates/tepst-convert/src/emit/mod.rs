// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#106)

//! 文書のノードから中間 Typst AST を作る（`docs/03_rust_engine.md` §2.1）。
//!
//! ノード種別ごとに [`Emit`] を実装する。ブロックは `block`、インラインは `inline`、プラグインのノードは
//! `plugin`、未知のノードと「未対応ノード」の枠は `unsupported` に置く。

mod block;
mod inline;
mod plugin;
mod table;
mod unsupported;

use std::collections::BTreeSet;

use tepst_model::{DocumentSettings, TepstError};

use crate::ast::Markup;
use crate::warning::{ConvertWarning, ConvertWarningKind};
use crate::{AssetRef, ConvertOptions};

/// 文書のノードを中間 Typst AST に変換する。
pub(crate) trait Emit {
    /// `out` に中間 Typst AST を足す。
    ///
    /// # Errors
    ///
    /// 既知のノードが不正なとき（埋め込めない識別子、範囲外の見出しの階層、不正な形の表など）は
    /// `TepstError::InvalidDocument` を返す（03 §2.1）。
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError>;
}

/// 変換中の状態。
pub(crate) struct Context<'a> {
    options: &'a ConvertOptions,
    math_check: Option<&'a mut crate::MathCheck<'a>>,
    assets: Vec<AssetRef>,
    seen_assets: BTreeSet<String>,
    warnings: Vec<ConvertWarning>,
    /// 今いるブロックの並び（外側から）。警告に付ける。
    blocks: Vec<BlockScope>,
    /// 改ページを置けない入れ物（リストの項目・引用・表のセル・プラグインの中身・枠）の深さ。
    containers: usize,
    /// 別行数式の直後から式の内側へ移す句読点（`settings.math.trailingPunctuation`。03 §2.7）。
    trailing_punctuation: Vec<char>,
    /// 文書の直下の段落を字下げの関数で包むか（`settings.text.firstLineIndent` があるか。03 §2.9）。
    indent_paragraphs: bool,
}

impl<'a> Context<'a> {
    /// `settings` は検査済み（`preamble` の `check_settings`）であること。
    pub(crate) fn new(
        options: &'a ConvertOptions,
        settings: &DocumentSettings,
        math_check: Option<&'a mut crate::MathCheck<'a>>,
    ) -> Self {
        Self {
            options,
            math_check,
            assets: Vec::new(),
            seen_assets: BTreeSet::new(),
            warnings: Vec::new(),
            blocks: Vec::new(),
            containers: 0,
            // 検査済みなので、どの要素も 1 字である
            trailing_punctuation: settings
                .math
                .trailing_punctuation
                .iter()
                .filter_map(|mark| mark.chars().next())
                .collect(),
            indent_paragraphs: settings.text.first_line_indent.is_some(),
        }
    }

    /// 構文検査を通った式に、呼び出し側から渡された実行時の検査を行う。
    fn check_math(&mut self, math: &crate::TypstMath, block: bool) -> Result<(), crate::MathError> {
        match &mut self.math_check {
            Some(check) => check(math, block),
            None => Ok(()),
        }
    }

    /// 集めたアセットと警告を返す。
    pub(crate) fn finish(self) -> (Vec<AssetRef>, Vec<ConvertWarning>) {
        (self.assets, self.warnings)
    }

    /// アセットのパスを記録する。既に同じパスがあれば重ねて入れない。
    fn record_asset(&mut self, path: &str) {
        if self.seen_assets.insert(path.to_owned()) {
            self.assets.push(AssetRef(path.to_owned()));
        }
    }

    /// 警告を足す。今いるブロックの ID を付ける。
    fn warn(&mut self, kind: ConvertWarningKind) {
        self.warnings.push(ConvertWarning {
            kind,
            block_id: self.blocks.last().map(|block| block.id.clone()),
        });
    }

    /// エラーのメッセージに付ける、今いるブロックの場所（`（ブロック <id>）`）。文書の直下なら空。
    fn location(&self) -> String {
        self.blocks
            .last()
            .map_or_else(String::new, |block| format!("（ブロック {}）", block.id))
    }

    /// ID `id` のブロックの中で `f` を実行する。
    fn in_block<R>(&mut self, id: &str, f: impl FnOnce(&mut Self) -> R) -> R {
        self.blocks.push(BlockScope { id: id.to_owned() });
        let result = f(self);
        self.blocks.pop();
        result
    }

    /// 文書の直下（どのブロックの中でもない）か。
    fn is_at_top_level(&self) -> bool {
        self.blocks.is_empty()
    }

    /// `c` が、別行数式の直後から式の内側へ移す句読点か。
    fn is_trailing_punctuation(&self, c: char) -> bool {
        self.trailing_punctuation.contains(&c)
    }

    /// 改ページを置けない入れ物の中で `f` を実行する。
    fn in_container<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> R {
        self.containers += 1;
        let result = f(self);
        self.containers -= 1;
        result
    }

    /// 改ページを置けない入れ物の中にいるか。
    fn is_in_container(&self) -> bool {
        self.containers > 0
    }

    /// プラグインが使える（`#ext.<plugin-id>` が定義されている）か。
    fn is_plugin_available(&self, plugin: &str) -> bool {
        self.options.available_plugins.contains(plugin)
    }
}

/// 変換中のブロック。
struct BlockScope {
    /// ブロックの ID。
    id: String,
}

/// 不正な文書のエラーを作る。
fn invalid(message: impl Into<String>) -> TepstError {
    TepstError::InvalidDocument {
        message: message.into(),
    }
}
