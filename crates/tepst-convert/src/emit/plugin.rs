// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#106)

//! プラグインのノードの出力（`docs/06_extensibility.md` §3.2）。
//!
//! 使えるプラグイン（`ConvertOptions::available_plugins`）のノードは `#ext.<plugin-id>.<node>(attrs..)[children]`
//! として出す。プラグイン ID とノードの名前は埋め込む前に検査し、埋め込めない文字があればエラーにする。
//! 使えないプラグインのノードは名前を Typst のコードに埋め込まない（枠のラベルは文字列リテラル）ので検査せず、
//! 「未対応ノード」の枠にして警告を足す。ノードの名前の規則は暫定で、#165 で決裁待ちである。

use serde_json::{Map, Value};
use tepst_model::{PluginBlockNode, PluginInlineNode, TepstError};

use super::block::mapped;
use super::{Context, Emit, invalid, unsupported};
use crate::ast::{Arg, Call, Expr, Ident, Markup};
use crate::escape::{is_identifier, is_kebab_identifier};
use crate::warning::ConvertWarningKind;

/// プラグインのノードを呼び出す名前空間（06 §3.2）。
const EXT: &str = "ext";

impl Emit for PluginBlockNode {
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        cx.in_block(&self.id, |cx| {
            let path = resolve(cx, &self.plugin, &self.node)?;
            // プラグインの関数や枠が中身を入れ物に入れることがあるので、中身では改ページを出さない
            let mut body = Vec::new();
            cx.in_container(|cx| self.children.emit(cx, &mut body))?;
            let markup = match path {
                Some(path) => plugin_call(path, &self.attrs, body),
                None => unsupported::block_frame(label(&self.plugin, &self.node), body),
            };
            out.push(mapped(&self.id, vec![markup]));
            Ok(())
        })
    }
}

impl Emit for PluginInlineNode {
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        let path = resolve(cx, &self.plugin, &self.node)?;
        let mut body = Vec::new();
        self.children.emit(cx, &mut body)?;
        out.push(match path {
            Some(path) => plugin_call(path, &self.attrs, body),
            None => unsupported::inline_frame(label(&self.plugin, &self.node), body),
        });
        Ok(())
    }
}

/// プラグインが使えるなら、検査した `ext.<plugin-id>.<node>` のパスを返す。使えないなら警告を足して `None` を返す。
///
/// # Errors
///
/// 使えるプラグインのノードで、名前が埋め込めない形のときは `TepstError::InvalidDocument` を返す。
fn resolve(
    cx: &mut Context<'_>,
    plugin: &str,
    node: &str,
) -> Result<Option<Vec<Ident>>, TepstError> {
    if !cx.is_plugin_available(plugin) {
        cx.warn(ConvertWarningKind::PluginUnavailable {
            plugin: plugin.to_owned(),
            node: node.to_owned(),
        });
        return Ok(None);
    }
    let plugin_ident = Ident::checked(plugin, is_kebab_identifier).ok_or_else(|| {
        invalid(format!(
            "プラグイン ID は kebab-case でなければなりません: {plugin:?}{}",
            cx.location()
        ))
    })?;
    let node_ident = Ident::checked(node, is_kebab_identifier).ok_or_else(|| {
        invalid(format!(
            "プラグインのノードの名前は kebab-case でなければなりません: {node:?}{}",
            cx.location()
        ))
    })?;
    Ok(Some(vec![Ident::fixed(EXT), plugin_ident, node_ident]))
}

/// 枠に表示する名前。
fn label(plugin: &str, node: &str) -> String {
    format!("{EXT}.{plugin}.{node}")
}

/// `#ext.<plugin-id>.<node>(attrs..)[children]` を作る。
///
/// 属性のキーが識別子として書けるなら名前付き引数（`key: value`）、書けないなら辞書の展開
/// （`..("key": value)`）で渡す。どちらも関数には同じ名前付き引数として届く。中身が無ければ `[..]` を付けない。
fn plugin_call(path: Vec<Ident>, attrs: &Map<String, Value>, body: Vec<Markup>) -> Markup {
    let args = attrs
        .iter()
        .map(|(key, value)| match Ident::checked(key, is_identifier) {
            Some(name) => Arg::Named(name, json_expr(value)),
            None => Arg::Spread(Expr::Dict(vec![(key.clone(), json_expr(value))])),
        })
        .collect();
    let content = if body.is_empty() { vec![] } else { vec![body] };
    Markup::Embed(Expr::Call(Call {
        path,
        args,
        content,
    }))
}

/// JSON の値を Typst の値にする。`null` は `none`、オブジェクトは辞書にする。キーの順序は保つ。
fn json_expr(value: &Value) -> Expr {
    match value {
        Value::Null => Expr::None,
        Value::Bool(value) => Expr::Bool(*value),
        Value::Number(number) => {
            if let Some(int) = number.as_i64() {
                Expr::Int(int)
            } else {
                // i64 に入らない整数と小数は浮動小数点数にする（Typst の整数は i64）
                number.as_f64().map_or(Expr::None, Expr::Float)
            }
        }
        Value::String(text) => Expr::Str(text.clone()),
        Value::Array(items) => Expr::Array(items.iter().map(json_expr).collect()),
        Value::Object(entries) => Expr::Dict(
            entries
                .iter()
                .map(|(key, value)| (key.clone(), json_expr(value)))
                .collect(),
        ),
    }
}
