// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#106)

//! ブロックの出力。
//!
//! 段落はマークアップのまま出し、それ以外のブロックは関数の呼び出し（`#heading(..)[..]` など）で出す。
//! `= ..` や `- ..` のマークアップは行頭や字下げに左右されるので、リストの項目や引用の中でも
//! 同じ形で出せる関数の呼び出しにそろえる。

use tepst_model::{
    BlockNode, BlockquoteBlock, CodeBlockNode, FigureAlign, FigureBlock, HeadingBlock, InlineNode,
    ListBlock, ParagraphAlign, ParagraphBlock, RawTypstBlock, TepstError, TitleBlock,
};

use super::{Context, Emit, invalid, unsupported};
use crate::ast::{Call, Expr, Markup};
use crate::escape::is_relative_length;
use crate::preamble::PARAGRAPH_FUNCTION;
use crate::raw_typst::check_raw_typst;
use crate::source_map::SourceMapBlockKind;
use crate::warning::ConvertWarningKind;

/// 空段落が Typst の空行折りたたみで消えるのを防ぐために出力するノーブレークスペース。
const EMPTY_PARAGRAPH_MARKUP: &str = r"\u{a0}";

/// 見出しの階層の範囲（05 §2）。
const HEADING_LEVELS: std::ops::RangeInclusive<u8> = 1..=6;

impl Emit for [BlockNode] {
    /// ブロックを空行で区切って並べる。何も出さないブロック（入れ物の中の改ページ）は詰める。
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        let mut emitted_any = false;
        for block in self {
            let mut markup = Vec::new();
            block.emit(cx, &mut markup)?;
            if markup.is_empty() {
                continue;
            }
            if emitted_any {
                out.push(Markup::ParBreak);
            }
            out.append(&mut markup);
            emitted_any = true;
        }
        Ok(())
    }
}

impl Emit for BlockNode {
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        match self {
            Self::Title(title) => title.emit(cx, out),
            Self::Heading(heading) => heading.emit(cx, out),
            Self::Paragraph(paragraph) => paragraph.emit(cx, out),
            Self::BulletList(list) => emit_list(list, "list", cx, out),
            Self::OrderedList(list) => emit_list(list, "enum", cx, out),
            Self::Blockquote(quote) => quote.emit(cx, out),
            Self::CodeBlock(code) => code.emit(cx, out),
            Self::Figure(figure) => figure.emit(cx, out),
            Self::Table(table) => table.emit(cx, out),
            Self::HorizontalRule { id } => {
                let line = Call::new("line").named("length", Expr::Fixed("100%"));
                out.push(mapped(id, vec![Markup::Embed(Expr::Call(line))]));
                Ok(())
            }
            Self::PageBreak { id } => {
                // Typst は入れ物の中の改ページをエラーにし、文書全体が組めなくなる。
                // 出力せずに警告にする（#106 の申し送り）
                if cx.is_in_container() {
                    cx.in_block(id, |cx| cx.warn(ConvertWarningKind::PageBreakInContainer));
                } else {
                    let pagebreak = Markup::Embed(Expr::Call(Call::new("pagebreak")));
                    out.push(mapped(id, vec![pagebreak]));
                }
                Ok(())
            }
            Self::RawTypst(raw) => raw.emit(cx, out),
            Self::PluginBlock(plugin) => plugin.emit(cx, out),
            Self::Unknown(value) => {
                unsupported::emit_unknown_block(value, cx, out);
                Ok(())
            }
        }
    }
}

impl Emit for TitleBlock {
    /// 中身は空でも渡す。省くと Typst は `document.title` を使い、未設定ならコンパイルエラーになる。
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        cx.in_block(&self.id, |cx| {
            let mut body = Vec::new();
            self.children.emit(cx, &mut body)?;
            let title = Call::new("title").content(body);
            out.push(mapped(&self.id, vec![Markup::Embed(Expr::Call(title))]));
            Ok(())
        })
    }
}

impl Emit for HeadingBlock {
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        if !HEADING_LEVELS.contains(&self.level) {
            return Err(invalid(format!(
                "見出しの level は 1 から 6 の整数でなければなりません: {}（ブロック {}）",
                self.level, self.id
            )));
        }
        cx.in_block(&self.id, |cx| {
            let mut body = Vec::new();
            self.children.emit(cx, &mut body)?;
            let heading = Call::new("heading")
                .named("level", Expr::Int(i64::from(self.level)))
                .content(body);
            out.push(mapped(&self.id, vec![Markup::Embed(Expr::Call(heading))]));
            Ok(())
        })
    }
}

impl Emit for ParagraphBlock {
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        let indent = cx.indent_paragraphs && cx.is_at_top_level() && is_indentable(self);
        cx.in_block(&self.id, |cx| {
            let mut body = Vec::new();
            self.children.emit(cx, &mut body)?;
            if body.is_empty() {
                body.push(Markup::Fixed(EMPTY_PARAGRAPH_MARKUP));
            }
            // 字下げは段落の関数で入れる。揃えの `#[..]` はその外側に置く（03 §2.9）
            let body = if indent {
                let call = Call::new(PARAGRAPH_FUNCTION).content(body);
                vec![Markup::Embed(Expr::Call(call))]
            } else {
                body
            };
            let body = match self.align {
                None => body,
                Some(align) => vec![Markup::Embed(Expr::Content(aligned(align, body)))],
            };
            out.push(mapped(&self.id, body));
            Ok(())
        })
    }
}

/// 字下げを入れられる段落か。空でなく、先頭のインラインが別行数式でないもの（03 §2.9）。
///
/// 空の段落と別行数式で始まる段落に入れると、式の前に空の行が 1 行増える。中身を出さないテキスト
/// （空の文字列）は数えない。
fn is_indentable(paragraph: &ParagraphBlock) -> bool {
    let first = paragraph
        .children
        .iter()
        .find(|node| !matches!(node, InlineNode::Text { text, .. } if text.is_empty()));
    match first {
        None | Some(InlineNode::Math { display: true, .. }) => false,
        Some(_) => true,
    }
}

/// 段落の揃えを `#set` ルールで付ける（05 §2）。
///
/// `#[..]` の中に置き、ルールがその段落だけに効くようにする。`left`・`center`・`right` は
/// 両端揃えを切る（文書の設定が両端揃えでも、指定した揃えにする）。
fn aligned(align: ParagraphAlign, body: Vec<Markup>) -> Vec<Markup> {
    let justify = |value| Markup::Set(Call::new("par").named("justify", Expr::Bool(value)));
    let side = |side| Markup::Set(Call::new("align").arg(Expr::Fixed(side)));
    let mut markup = match align {
        ParagraphAlign::Justify => vec![justify(true)],
        ParagraphAlign::Left => vec![justify(false), side("left")],
        ParagraphAlign::Center => vec![justify(false), side("center")],
        ParagraphAlign::Right => vec![justify(false), side("right")],
    };
    markup.extend(body);
    markup
}

/// 箇条書き（`list`）と番号付きリスト（`enum`）。項目ごとに中身の引数を 1 つ渡す。
fn emit_list(
    list: &ListBlock,
    function: &'static str,
    cx: &mut Context<'_>,
    out: &mut Vec<Markup>,
) -> Result<(), TepstError> {
    cx.in_block(&list.id, |cx| {
        let mut call = Call::new(function);
        for item in &list.items {
            let body = cx.in_block(&item.id, |cx| {
                cx.in_container(|cx| {
                    let mut body = Vec::new();
                    item.children.emit(cx, &mut body)?;
                    Ok::<_, TepstError>(body)
                })
            })?;
            call = call.content(vec![mapped(&item.id, body)]);
        }
        out.push(mapped(&list.id, vec![Markup::Embed(Expr::Call(call))]));
        Ok(())
    })
}

impl Emit for BlockquoteBlock {
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        cx.in_block(&self.id, |cx| {
            let mut body = Vec::new();
            cx.in_container(|cx| self.children.emit(cx, &mut body))?;
            let quote = Call::new("quote")
                .named("block", Expr::Bool(true))
                .content(body);
            out.push(mapped(&self.id, vec![Markup::Embed(Expr::Call(quote))]));
            Ok(())
        })
    }
}

impl Emit for CodeBlockNode {
    fn emit(&self, _cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        let mut raw = Call::new("raw")
            .arg(Expr::Str(self.src.clone()))
            .named("block", Expr::Bool(true));
        if let Some(language) = &self.language {
            raw = raw.named("lang", Expr::Str(language.clone()));
        }
        out.push(mapped(&self.id, vec![Markup::Embed(Expr::Call(raw))]));
        Ok(())
    }
}

impl Emit for FigureBlock {
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        cx.in_block(&self.id, |cx| {
            let has_caption = has_content(&self.caption);
            let mut caption = Vec::new();
            if has_caption {
                self.caption.emit(cx, &mut caption)?;
            }
            if !is_valid_asset_path(&self.asset) {
                cx.warn(ConvertWarningKind::InvalidFigureAsset {
                    asset: self.asset.clone(),
                });
                let frame = unsupported::block_frame("figure".to_owned(), caption);
                out.push(mapped(&self.id, vec![frame]));
                return Ok(());
            }
            cx.record_asset(&self.asset);
            let path = cx
                .options
                .figure_asset_paths
                .get(&self.asset)
                .unwrap_or(&self.asset);
            let mut image = Call::new("image").arg(Expr::Str(path.clone()));
            if let Some(width) = &self.width {
                if is_relative_length(width) {
                    image = image.named("width", Expr::Length(width.clone()));
                } else {
                    cx.warn(ConvertWarningKind::InvalidFigureWidth {
                        width: width.clone(),
                    });
                }
            }
            let figure = Call::new("figure").arg(Expr::Call(image));
            // キャプションの無い図は番号を進めない。`caption` を省くだけでは、Typst は番号を進める（03 §2.6。#487）
            let figure = if has_caption {
                figure.named("caption", Expr::Content(caption))
            } else {
                figure.named("numbering", Expr::None)
            };
            let figure_markup = Markup::Embed(Expr::Call(figure));
            // `figure` は組み込みの規則で中身を中央に揃えるので、外側の `#set align(..)` は効かない。
            // `show` ルールで図に揃えを設定し、画像とキャプションをまとめて寄せる
            let show_align = match self.align {
                FigureAlign::Center => None,
                FigureAlign::Left => Some("#show figure: set align(left)\n"),
                FigureAlign::Right => Some("#show figure: set align(right)\n"),
            };
            let body = match show_align {
                None => vec![figure_markup],
                Some(rule) => vec![Markup::Embed(Expr::Content(vec![
                    Markup::Fixed(rule),
                    figure_markup,
                ]))],
            };
            out.push(mapped(&self.id, body));
            Ok(())
        })
    }
}

/// 図のキャプションが中身を持つか。空のテキストと強制改行だけの並びは、中身が無いと見なす（05 §2）。
///
/// エディタの判定（`editor-core` の `tiptap-adapter.ts` の `hasNoContent`。正規化で空のテキストを落とした後に、
/// 強制改行だけかを見る）と同じにする。空白だけのテキストは中身として扱う。
fn has_content(inlines: &[InlineNode]) -> bool {
    inlines.iter().any(|node| match node {
        InlineNode::Text { text, .. } => !text.is_empty(),
        InlineNode::HardBreak => false,
        _ => true,
    })
}

/// 図の `asset` が `assets/` の下の単一のファイル名（`"assets/fig1.png"` など）かどうか。
///
/// 空のファイル名・`.`・`..`・部分ディレクトリ・`\`・制御文字を含まないことを確かめる。
fn is_valid_asset_path(path: &str) -> bool {
    let Some(name) = path.strip_prefix("assets/") else {
        return false;
    };
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\'])
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

impl Emit for RawTypstBlock {
    /// 書かれたソースをそのまま出す（F-16）。誤りは Typst のコンパイルエラーになる。
    ///
    /// ただし、ブロックコメント・文字列・raw・数式を開いたまま終わるソースは、後ろのブロックを飲み込むので
    /// 出さず、「`RawTypst` のエラー」の枠と警告にする（03 §2.5。#241）。
    fn emit(&self, cx: &mut Context<'_>, out: &mut Vec<Markup>) -> Result<(), TepstError> {
        if let Err(error) = check_raw_typst(&self.src) {
            cx.in_block(&self.id, |cx| {
                cx.warn(ConvertWarningKind::InvalidRawTypst {
                    error,
                    src: self.src.clone(),
                });
            });
            // 出力は `src` ではないので、RawTypst の種類では記録しない（03 §2.2）
            out.push(mapped(
                &self.id,
                vec![unsupported::raw_typst_error_block(&self.src)],
            ));
            return Ok(());
        }
        out.push(Markup::Mapped {
            node_id: self.id.clone(),
            kind: SourceMapBlockKind::RawTypst,
            body: vec![Markup::Verbatim(self.src.clone())],
        });
        Ok(())
    }
}

/// ソースマップに記録する部分を作る。
pub(super) fn mapped(id: &str, body: Vec<Markup>) -> Markup {
    Markup::Mapped {
        node_id: id.to_owned(),
        kind: SourceMapBlockKind::Other,
        body,
    }
}
