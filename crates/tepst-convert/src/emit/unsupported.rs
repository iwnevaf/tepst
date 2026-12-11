// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#106)

//! 「未対応ノード」の枠（`docs/05_document_model.md` §2.1、`docs/06_extensibility.md` §3.2）。
//!
//! 未知のノードと、使えないプラグインのノードを、灰色の線で囲んだ枠として出す。枠にはノードの種類の名前を
//! 等幅で表示する。言語に依らない表示にするため、説明の文は入れない（何が起きたかは警告で伝える）。
//!
//! 誤った数式は「数式のエラー」の枠（赤い線）にし、書かれた式を等幅で表示する（03 §2.1）。閉じていないものを
//! 含む `RawTypst` のブロックも、同じ赤い線の枠に書かれたソースを等幅で表示する（03 §2.5。#241）。

use serde_json::Value;

use super::Context;
use super::block::mapped;
use crate::ast::{Call, Expr, Markup};
use crate::warning::ConvertWarningKind;

/// 枠の線。
const FRAME_STROKE: &str = "0.5pt + gray";

/// 「数式のエラー」・「`RawTypst` のエラー」の枠の線。
const ERROR_STROKE: &str = "0.5pt + red";

/// 未知のブロックを枠にする。`id` があればソースマップに記録する。
pub(super) fn emit_unknown_block(value: &Value, cx: &mut Context<'_>, out: &mut Vec<Markup>) {
    let node_type = node_type(value);
    let frame = block_frame(node_type.clone(), Vec::new());
    let kind = ConvertWarningKind::UnknownNode { node_type };
    if let Some(id) = value.get("id").and_then(Value::as_str) {
        cx.in_block(id, |cx| cx.warn(kind));
        out.push(mapped(id, vec![frame]));
    } else {
        cx.warn(kind);
        out.push(frame);
    }
}

/// 未知のインラインを枠にする。
pub(super) fn emit_unknown_inline(value: &Value, cx: &mut Context<'_>, out: &mut Vec<Markup>) {
    let node_type = node_type(value);
    out.push(inline_frame(node_type.clone(), Vec::new()));
    cx.warn(ConvertWarningKind::UnknownNode { node_type });
}

/// ディスプレイの数式の「数式のエラー」の枠。書かれた式（前後の空白を除く）を等幅で表示する。
pub(super) fn math_error_block(src: &str) -> Markup {
    frame_block(ERROR_STROKE, vec![label_markup(src.trim().to_owned())])
}

/// インラインの数式の「数式のエラー」の枠。書かれた式（前後の空白を除く）を等幅で表示する。
pub(super) fn math_error_inline(src: &str) -> Markup {
    frame_inline(ERROR_STROKE, vec![label_markup(src.trim().to_owned())])
}

/// 「`RawTypst` のエラー」の枠。書かれたソースを、そのまま等幅のブロック（`#raw(.., block: true)`）で表示する。
pub(super) fn raw_typst_error_block(src: &str) -> Markup {
    let source = Call::new("raw")
        .arg(Expr::Str(src.to_owned()))
        .named("block", Expr::Bool(true));
    frame_block(ERROR_STROKE, vec![Markup::Embed(Expr::Call(source))])
}

/// ブロックの枠。中身があれば、名前の下に並べる。
pub(super) fn block_frame(label: String, body: Vec<Markup>) -> Markup {
    let mut content = vec![label_markup(label)];
    if !body.is_empty() {
        content.push(Markup::ParBreak);
        content.extend(body);
    }
    frame_block(FRAME_STROKE, content)
}

/// 線 `stroke` のブロックの枠。
fn frame_block(stroke: &'static str, content: Vec<Markup>) -> Markup {
    let frame = Call::new("block")
        .named("stroke", Expr::Fixed(stroke))
        .named("inset", Expr::Fixed("0.5em"))
        .named("width", Expr::Fixed("100%"))
        .content(content);
    Markup::Embed(Expr::Call(frame))
}

/// インラインの枠。中身があれば、名前の後ろに並べる。
pub(super) fn inline_frame(label: String, body: Vec<Markup>) -> Markup {
    let mut content = vec![label_markup(label)];
    if !body.is_empty() {
        content.push(Markup::Text(" ".to_owned()));
        content.extend(body);
    }
    frame_inline(FRAME_STROKE, content)
}

/// 線 `stroke` のインラインの枠。
fn frame_inline(stroke: &'static str, content: Vec<Markup>) -> Markup {
    let frame = Call::new("box")
        .named("stroke", Expr::Fixed(stroke))
        .named("inset", Expr::Fixed("(x: 0.2em)"))
        .named("outset", Expr::Fixed("(y: 0.2em)"))
        .content(content);
    Markup::Embed(Expr::Call(frame))
}

/// 枠に表示する名前（等幅）。
fn label_markup(label: String) -> Markup {
    Markup::Embed(Expr::Call(Call::new("raw").arg(Expr::Str(label))))
}

/// 未知のノードの `type`。`load` を通った文書では必ず文字列である。
fn node_type(value: &Value) -> String {
    value
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}
