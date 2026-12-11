// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#22)

//! 出力（PDF・SVG）と診断情報。

use std::ops::Range;

use tepst_convert::{SourceMap, SourceMapBlockKind};
use tepst_model::{Diagnostic, DiagnosticSeverity, TepstError};
use typst::diag::{Severity, SourceDiagnostic};
use typst::foundations::Smart;
use typst::utils::hash128;
use typst::{World, WorldExt};
use typst_layout::{Page, PagedDocument};
use typst_pdf::PdfOptions;
use typst_svg::SvgOptions;

use crate::world::TepstWorld;

/// UTF-8 のバイト範囲を UTF-16 のコード単位の範囲に変換する（`docs/03_rust_engine.md` §2.3）。
pub(crate) fn to_utf16_range(text: &str, byte_range: Range<usize>) -> Option<Range<usize>> {
    let prefix = text.get(..byte_range.start)?;
    let spanned = text.get(byte_range)?;
    let start = prefix.encode_utf16().count();
    let len = spanned.encode_utf16().count();
    Some(start..(start + len))
}

/// Typst の診断の位置を、ブロックの ID とブロックの中の UTF-16 の範囲にする（03 §2.2・§2.3）。
///
/// 範囲をすべて含む最も内側のブロック（[`SourceMap::lookup_range`]）を選ぶ。範囲は、そのブロックが `RawTypst` のときだけ
/// 出力（`src` そのもの）の先頭からの位置にし、ほかのブロックでは `None` にする（ブロックの ID だけを返す）。
/// 範囲をすべて含むブロックが無いとき（閉じない文字列・raw の範囲は、ファイルの末尾まで伸びる）は、始点を含む最も内側の
/// ブロック（[`SourceMap::lookup_entry`]）の ID だけを返し、範囲は `None` にする。
/// メインのファイル以外・ブロックの外（プリアンブルなど）を指す診断と、位置の無い診断は `(None, None)`。
fn block_position(
    world: &TepstWorld,
    source_map: &SourceMap,
    diagnostic: &SourceDiagnostic,
) -> (Option<String>, Option<Range<usize>>) {
    // 今はメインのファイルしか無いが、パッケージなど別のファイルの位置をメインの位置と取り違えないようにする
    if diagnostic.span.id() != Some(world.main()) {
        return (None, None);
    }
    let Some(byte_range) = world.range(diagnostic.span) else {
        return (None, None);
    };
    let Some(entry) = source_map.lookup_range(&byte_range) else {
        // 範囲がブロックの外まで伸びる。始点のブロックに結び付けるが、範囲はブロックの中に収まらないので渡さない
        let node_id = source_map
            .lookup_entry(byte_range.start)
            .map(|entry| entry.node_id.clone());
        return (node_id, None);
    };
    let node_id = Some(entry.node_id.clone());
    // RawTypst 以外の出力の中の位置は、TS が持つ文書の中の位置にならないので渡さない（03 §2.2）
    if entry.kind != SourceMapBlockKind::RawTypst {
        return (node_id, None);
    }
    let block_start = entry.byte_range.start;
    let range = world
        .main_text()
        .get(entry.byte_range.clone())
        .and_then(|block| {
            to_utf16_range(
                block,
                (byte_range.start - block_start)..(byte_range.end - block_start),
            )
        });
    (node_id, range)
}

fn diagnostic_from_source(
    world: &TepstWorld,
    source_map: &SourceMap,
    diagnostic: &SourceDiagnostic,
) -> Diagnostic {
    let severity = match diagnostic.severity {
        Severity::Error => DiagnosticSeverity::Error,
        Severity::Warning => DiagnosticSeverity::Warning,
    };
    let (block_id, range) = block_position(world, source_map, diagnostic);
    Diagnostic {
        severity,
        message: diagnostic.message.to_string(),
        block_id,
        math_id: None,
        range,
        hints: diagnostic
            .hints
            .iter()
            .map(|hint| hint.v.to_string())
            .collect(),
    }
}

/// Typst の診断情報の列を `Diagnostic` の列にする。位置は `source_map` でブロックの中の位置にする。
pub(crate) fn diagnostics(
    world: &TepstWorld,
    source_map: &SourceMap,
    diagnostics: &[SourceDiagnostic],
) -> Vec<Diagnostic> {
    diagnostics
        .iter()
        .map(|diagnostic| diagnostic_from_source(world, source_map, diagnostic))
        .collect()
}

/// Typst の診断情報の列を `TepstError::Compile` にする。
pub(crate) fn compile_error(
    world: &TepstWorld,
    source_map: &SourceMap,
    errors: &[SourceDiagnostic],
) -> TepstError {
    TepstError::Compile {
        diagnostics: diagnostics(world, source_map, errors),
    }
}

/// ページの内容のハッシュ（03 §3.1）。
///
/// フレームに加えて、SVG に効く背景（`fill`）やページ番号なども含めて `Page` 全体から計算する。
/// `hash128` は `usize` の幅に左右されるので、ランタイム（64 ビットと wasm32）の間では値が違うことがある。
/// 同じセッションの前回と比べるためだけに使う。
///
/// フレームはソースの位置（`Span`）も持つので、編集でソースの位置が振り直されると、見た目の同じページも
/// 変わったとみなすことがある。SVG を余分に作るだけで、表示は正しい。
pub(crate) fn page_hash(page: &Page) -> u128 {
    hash128(page)
}

/// ページを SVG にする。
pub(crate) fn page_svg(page: &Page) -> String {
    typst_svg::svg(page, &SvgOptions::default())
}

/// コンパイル済みの文書を PDF にする。
///
/// 同じ文書から毎回同じバイト列が出るようにする（3 ランタイムでの比較に使うため）。
/// - 作成日時: 渡さない（`timestamp: None`）。文書が `#set document(date: ..)` で指定したときだけ入る。
/// - 文書 ID: `meta.docId` を Typst に渡す。ID の無い入力には Typst の既定値を使う。
/// - `/Creator`: 既定（`Typst <版>`）のまま。同じ版の Typst なら同じになる。
pub(crate) fn export_pdf(
    world: &TepstWorld,
    source_map: &SourceMap,
    document: &PagedDocument,
    doc_id: Option<&str>,
) -> Result<Vec<u8>, TepstError> {
    let options = PdfOptions {
        ident: doc_id.map_or(Smart::Auto, |id| Smart::Custom(id.to_owned())),
        creator: Smart::Auto,
        timestamp: None,
        ..PdfOptions::default()
    };
    typst_pdf::pdf(document, &options).map_err(|errors| compile_error(world, source_map, &errors))
}
