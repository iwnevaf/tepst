// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#22)

//! 長く生きるコンパイルセッション（03 §3）。
//!
//! 文書（`tepst_model::Document`）を変換・コンパイルして、プレビュー（ページの SVG）・`check`（ページ数と診断）・
//! PDF を返す。

use std::sync::Arc;

use tepst_convert::{
    ConvertOptions, ConvertWarning, ConvertWarningKind, MathError, MathErrorKind, SourceMap,
    SourceMapBlockKind, TypstMath,
};
use tepst_model::{
    CheckOptions, CheckResult, Diagnostic, DiagnosticSeverity, Document, PageOut, PdfOptions,
    PreviewOptions, PreviewResult, TepstError,
};
use typst::diag::Warned;
use typst::foundations::Datetime;
use typst::{World, WorldExt};
use typst_layout::PagedDocument;

use crate::output;
use crate::provider::{
    AssetProvider, Clock, FontProvider, MemoryAssetProvider, MemoryPackageProvider, PackageProvider,
};
use crate::world::TepstWorld;

/// `comemo::evict` に渡す値（キャッシュの結果を残す、使われなかったコンパイルの回数）の既定値（03 §3.1）。
///
/// 計測して決めるまでの初期値。モバイルなどでは [`Session::set_evict_max_age`] で変える（02 §7.2 の 7）。
pub const DEFAULT_EVICT_MAX_AGE: usize = 10;

/// コンパイルセッション。
///
/// 文書を開いている間ずっと保持し、Typst のメモ化キャッシュを活かす（03 §3.1）。
pub struct Session {
    world: TepstWorld,
    /// 文書の定義・設定・日付・アセットを共有しない、式の単体検査専用の World。
    math_world: TepstWorld,
    /// 直前に成功したプレビューの各ページのハッシュ。失敗したプレビュー・`check`・PDF の出力では変えない。
    page_hashes: Vec<u128>,
    evict_max_age: usize,
    clock: Option<Arc<dyn Clock>>,
}

/// 変換とコンパイルの結果。
struct Compiled {
    source_map: SourceMap,
    /// コンパイルに失敗したら `None`。
    document: Option<PagedDocument>,
    /// 変換の警告、コンパイルのエラー、コンパイルの警告の順。
    diagnostics: Vec<Diagnostic>,
    /// 書かれた内容の一部を枠にして組まなかったか（[`hides_content`]）。そのとき、読んだアセットの一覧は欠けうる。
    has_hidden_content: bool,
}

impl Session {
    /// フォント・文書の画像などのアセット・外部パッケージを渡してセッションを作る（03 §3）。
    ///
    /// アセットは文書の図（`assets/<ファイル名>`）のコンパイルで、パッケージは `RawTypst` の
    /// `#import "@preview/..."` のコンパイルで読む。どちらも無い場合は空の [`MemoryAssetProvider`]・
    /// [`MemoryPackageProvider`] を渡す。
    pub fn new(
        fonts: Arc<dyn FontProvider>,
        assets: Arc<dyn AssetProvider>,
        packages: Arc<dyn PackageProvider>,
    ) -> Self {
        Self {
            world: TepstWorld::new(fonts.clone(), assets, packages),
            math_world: TepstWorld::new(
                fonts,
                Arc::new(MemoryAssetProvider::new()),
                Arc::new(MemoryPackageProvider::new()),
            ),
            page_hashes: Vec::new(),
            evict_max_age: DEFAULT_EVICT_MAX_AGE,
            clock: None,
        }
    }

    /// Typst の `datetime.today()` が返す日付を設定する。
    ///
    /// エンジンは OS の時刻を読まないので、必要なら呼び出し側が渡す。
    /// 既定は `None` で、そのとき `datetime.today()` はコンパイルエラーになる。
    pub fn set_today(&mut self, today: Option<Datetime>) {
        self.world.set_today(today);
    }

    /// 結果の `elapsed_ms` を測る時計を設定する。設定しなければ `elapsed_ms` は 0 になる。
    pub fn set_clock(&mut self, clock: Arc<dyn Clock>) {
        self.clock = Some(clock);
    }

    /// コンパイルのたびに呼ぶ `comemo::evict` の値を設定する（既定は [`DEFAULT_EVICT_MAX_AGE`]）。
    ///
    /// 値はセッションごとに持つが、`comemo` のキャッシュはプロセス（Web では Worker）で共有なので、
    /// `comemo::evict` はほかのセッション（と `MathEngine`）のキャッシュにも効く。**同じプロセスのすべてのセッションで
    /// 同じ値を使うこと。** 違う値を混ぜると、最も小さい値のセッションがコンパイルするたびに、ほかのセッションの
    /// キャッシュもその値で捨てられる。
    /// 0 にすると、コンパイルのたびにキャッシュをすべて捨てる。
    pub fn set_evict_max_age(&mut self, max_age: usize) {
        self.evict_max_age = max_age;
    }

    /// コンパイルのたびに呼ぶ `comemo::evict` の値（[`Session::set_evict_max_age`]）。
    #[must_use]
    pub fn evict_max_age(&self) -> usize {
        self.evict_max_age
    }

    /// 文書を変換・コンパイルして、プレビューのページを返す（03 §3・§3.1）。
    ///
    /// 前回のプレビューとハッシュが違うページだけ SVG を作る（`options.is_full_refresh` なら全ページ）。
    /// コンパイルエラーは `Err` にせず `diagnostics` に入れ、`pages` を空にする。このときと `check`・PDF の出力は、
    /// ページのハッシュを変えない。
    ///
    /// # Errors
    ///
    /// 文書が不正で変換できないときは `TepstError::InvalidDocument` を返す。
    pub fn preview(
        &mut self,
        doc: &Document,
        options: &PreviewOptions,
    ) -> Result<PreviewResult, TepstError> {
        let start = self.now_ms();
        let Compiled {
            document,
            diagnostics,
            ..
        } = self.compile(doc, true)?;
        let pages = document
            .map(|document| self.changed_pages(&document, options.is_full_refresh))
            .unwrap_or_default();
        Ok(PreviewResult {
            generation: options.generation,
            pages,
            diagnostics,
            elapsed_ms: self.elapsed_ms(start),
        })
    }

    /// 文書を変換・コンパイルして、ページ数と診断と組版で読んだ画像の一覧だけを返す（03 §3）。
    /// SVG は作らず、ページのハッシュも変えない。
    ///
    /// # Errors
    ///
    /// 文書が不正で変換できないときは `TepstError::InvalidDocument` を返す。
    pub fn check(
        &mut self,
        doc: &Document,
        options: &CheckOptions,
    ) -> Result<CheckResult, TepstError> {
        let start = self.now_ms();
        let Compiled {
            document,
            diagnostics,
            has_hidden_content,
            ..
        } = self.compile(doc, false)?;
        Ok(CheckResult {
            generation: options.generation,
            page_count: document
                .as_ref()
                .map(|document| to_u32(document.pages().len())),
            diagnostics,
            elapsed_ms: self.elapsed_ms(start),
            // compile の後も、次の要求の begin_compile までは今回読んだ一覧が残っている。
            // 枠にして組まなかった内容があれば、その内容が読むはずのアセットが欠けうるので、一覧を省く（03 §3。#502）
            used_assets: (document.is_some() && !has_hidden_content)
                .then(|| self.world.used_assets()),
        })
    }

    /// 文書を変換・コンパイルして PDF を作る。
    ///
    /// 同じ文書・同じフォント・同じ日付なら、毎回同じバイト列を返す。
    /// 変換とコンパイルの警告は返さない。PDF の出力の前の警告は `check` で得る（03 §3）。
    ///
    /// # Errors
    ///
    /// 文書が不正で変換できないときは `TepstError::InvalidDocument` を返す。
    /// コンパイルに失敗したとき、`AssetProvider` が見つからないと返したアセットがあれば
    /// `TepstError::AssetNotFound`（名前順で最初のもの）を、無ければ `PackageProvider` が失敗した
    /// パッケージの `TepstError::Package` を、どちらも無ければ `TepstError::Compile` を返す。
    /// PDF の出力に失敗したときも `TepstError::Compile` を返す。
    pub fn export_pdf(
        &mut self,
        doc: &Document,
        options: &PdfOptions,
    ) -> Result<Vec<u8>, TepstError> {
        // 項目を足したときに、ここで使い忘れるとコンパイルエラーになるように分解しておく
        let PdfOptions {} = *options;
        let compiled = self.compile(doc, false)?;
        let Some(document) = compiled.document else {
            // 画像やパッケージの不足は、診断の文面より具体的に伝えられるので、先に返す。
            // 今の app-core は出力の前に check で止めるため画面には届かず、直接 export_pdf を呼ぶ場合に届く（03 §3）
            if let Some(path) = self.world.missing_assets().into_iter().next() {
                return Err(TepstError::AssetNotFound { path });
            }
            if let Some((spec, message)) = self.world.failed_package() {
                return Err(TepstError::Package { spec, message });
            }
            return Err(TepstError::Compile {
                diagnostics: compiled.diagnostics,
            });
        };
        // compile が最後に設定した World と、その再変換後のソースマップを使う。
        output::export_pdf(
            &self.world,
            &compiled.source_map,
            &document,
            doc.meta
                .doc_id
                .as_ref()
                .map(tepst_model::DocumentId::as_str),
        )
    }

    /// Typst ソースをコンパイルして PDF を作る。診断の位置は `source_map` でブロックの中の位置にする。
    #[cfg(test)]
    fn export_mapped_pdf(
        &mut self,
        typst_source: &str,
        source_map: &SourceMap,
    ) -> Result<Vec<u8>, TepstError> {
        self.world.begin_compile();
        self.world.set_main_text(typst_source);
        let compiled = typst::compile::<PagedDocument>(&self.world).output;
        self.evict();
        self.world.clear_files();
        let document =
            compiled.map_err(|errors| output::compile_error(&self.world, source_map, &errors))?;
        output::export_pdf(&self.world, source_map, &document, None)
    }

    /// ソースマップの無い Typst ソースをコンパイルして PDF を作る（テスト用）。診断はブロックを指さない。
    #[cfg(test)]
    fn export_source_pdf(&mut self, typst_source: &str) -> Result<Vec<u8>, TepstError> {
        self.export_mapped_pdf(typst_source, &SourceMap::default())
    }

    /// 文書を変換してコンパイルする。コンパイルエラーは `Err` にせず、診断に入れる。
    fn compile(&mut self, doc: &Document, preview: bool) -> Result<Compiled, TepstError> {
        self.world.begin_compile();
        let mut options = ConvertOptions {
            fonts: self.world.font_availability(&doc.settings.text.font),
            ..ConvertOptions::default()
        };
        let mut converted = tepst_convert::convert(doc, &options)?;
        // RawTypst の規則は画像の形式・色プロファイルや、図から参照するファイル自体を変えられる。
        if preview
            && !converted
                .source_map
                .entries()
                .iter()
                .any(|entry| entry.kind == SourceMapBlockKind::RawTypst)
        {
            options.figure_asset_paths = self.world.prepare_preview_images(&converted.assets);
            if !options.figure_asset_paths.is_empty() {
                converted = tepst_convert::convert(doc, &options)?;
            }
        }
        // 式を単体で検査するときも、文書と同じフォントで組む（数式のフォントが無いとエラーになるため）
        let math_preamble = tepst_convert::font_rules(&doc.settings.text.font, &options.fonts);
        self.world.set_main_text(&converted.main_source);
        let mut compiled = typst::compile::<PagedDocument>(&self.world);
        if compiled.output.is_err() && !options.figure_asset_paths.is_empty() {
            // 縮小画像にしたために組版できない場合も、元の図を組めるようにする。
            options.figure_asset_paths.clear();
            self.world.clear_files();
            converted = tepst_convert::convert(doc, &options)?;
            self.world.set_main_text(&converted.main_source);
            compiled = typst::compile::<PagedDocument>(&self.world);
        }
        if compiled.output.is_err() {
            // 成功時は単体検査しない。単体では失敗する文書内の定義を使った式を守る（03 §2.1）。
            converted =
                tepst_convert::convert_with_math_check(doc, &options, &mut |math, block| {
                    check_math(&mut self.math_world, &math_preamble, math, block)
                })?;
            self.world.set_main_text(&converted.main_source);
            compiled = typst::compile::<PagedDocument>(&self.world);
        }
        let has_hidden_content = converted
            .warnings
            .iter()
            .any(|warning| hides_content(&warning.kind));
        let mut diagnostics: Vec<Diagnostic> =
            converted.warnings.iter().map(warning_diagnostic).collect();
        let Warned { output, warnings } = compiled;
        self.evict();
        self.world.clear_files();
        let document = match output {
            Ok(document) => Some(document),
            Err(errors) => {
                diagnostics.extend(output::diagnostics(
                    &self.world,
                    &converted.source_map,
                    &errors,
                ));
                None
            }
        };
        diagnostics.extend(output::diagnostics(
            &self.world,
            &converted.source_map,
            &warnings,
        ));
        Ok(Compiled {
            source_map: converted.source_map,
            document,
            diagnostics,
            has_hidden_content,
        })
    }

    /// 前回とハッシュが違うページ（`is_full_refresh` なら全ページ）だけ SVG を作り、ハッシュを更新する。
    fn changed_pages(&mut self, document: &PagedDocument, is_full_refresh: bool) -> Vec<PageOut> {
        let hashes: Vec<u128> = document.pages().iter().map(output::page_hash).collect();
        let pages = document
            .pages()
            .iter()
            .zip(&hashes)
            .enumerate()
            .map(|(index, (page, hash))| {
                let is_unchanged = !is_full_refresh && self.page_hashes.get(index) == Some(hash);
                PageOut {
                    index: to_u32(index),
                    hash: format!("{hash:032x}"),
                    svg: (!is_unchanged).then(|| output::page_svg(page)),
                }
            })
            .collect();
        self.page_hashes = hashes;
        pages
    }

    /// 使われなかったキャッシュを捨てる（03 §3.1）。値は [`Session::evict_max_age`] を使う。
    fn evict(&self) {
        typst::comemo::evict(self.evict_max_age);
    }

    fn now_ms(&self) -> Option<f64> {
        self.clock.as_ref().map(|clock| clock.now_ms())
    }

    /// `start` からの経過時間（ミリ秒）。時計が無ければ 0。
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "f64 から u32 への as は範囲外を飽和させ、NaN を 0 にする"
    )]
    fn elapsed_ms(&self, start: Option<f64>) -> u32 {
        match (start, self.now_ms()) {
            (Some(start), Some(end)) => (end - start).round() as u32,
            _ => 0,
        }
    }

    /// 直前に変換した Typst ソース（テスト・デバッグ用。バインディングでは公開しない）。
    pub fn typst_source(&self) -> &str {
        self.world.main_text()
    }
}

/// 構文検査済みの式を単体で組版する。結果は今回の変換の警告に保持し、次回の要求へ持ち越さない。
///
/// `preamble` は式の前に置くフォントの規則（[`tepst_convert::font_rules`]）。
fn check_math(
    world: &mut TepstWorld,
    preamble: &str,
    math: &TypstMath,
    block: bool,
) -> Result<(), MathError> {
    let equation = if block {
        math.display_source()
    } else {
        math.inline_source()
    };
    world.set_main_text(&format!("{preamble}{equation}"));
    typst::compile::<PagedDocument>(world)
        .output
        .map(|_| ())
        .map_err(|errors| {
            let range = errors.first().and_then(|error| {
                if error.span.id() != Some(world.main()) {
                    return None;
                }
                let range = world.range(error.span)?;
                let prefix = preamble.len() + if block { 2 } else { 1 };
                let start = range.start.checked_sub(prefix)?;
                let end = range.end.checked_sub(prefix)?;
                let src_start = math.src_start()?;
                (end <= math.as_str().len()).then_some(start + src_start..end + src_start)
            });
            MathError {
                kind: MathErrorKind::Runtime {
                    message: errors
                        .iter()
                        .map(|error| error.message.to_string())
                        .collect::<Vec<_>>()
                        .join("; "),
                },
                range,
            }
        })
}

/// 変換の警告が、書かれた内容を組まずに枠にしたものか（03 §3。#502）。
///
/// 誤った数式（数式の誤りの分離で、文書の定義を使う正しい式も枠になる。03 §2.1）・閉じていない `RawTypst`・
/// 未知のノード・使えないプラグインのノード・パスの誤った図は、中身を組まないので、直した後に読むアセットを今は読まない。
fn hides_content(kind: &ConvertWarningKind) -> bool {
    match kind {
        ConvertWarningKind::UnknownNode { .. }
        | ConvertWarningKind::PluginUnavailable { .. }
        | ConvertWarningKind::InvalidMath { .. }
        | ConvertWarningKind::InvalidRawTypst { .. }
        | ConvertWarningKind::InvalidFigureAsset { .. } => true,
        ConvertWarningKind::PageBreakInContainer
        | ConvertWarningKind::InvalidFigureWidth { .. }
        | ConvertWarningKind::UnknownTemplate { .. }
        | ConvertWarningKind::MissingFont { .. } => false,
    }
}

/// ページの番号・数を `u32` にする。`u32` を超えるページ数は扱えないので、飽和させる。
fn to_u32(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

/// 変換の警告を診断にする（03 §2.2・§3）。警告の元のブロックの ID を載せる。
///
/// 誤った数式の警告は、数式の `id`（`math_id`）と、式の `src` の中の UTF-16 の範囲も載せる。
/// ほかの警告は Typst のソースを指さないので、範囲を持たない。
fn warning_diagnostic(warning: &ConvertWarning) -> Diagnostic {
    let (math_id, range) = match &warning.kind {
        ConvertWarningKind::InvalidMath {
            error,
            math_id,
            src,
        } => (
            Some(math_id.clone()),
            error
                .range
                .clone()
                .and_then(|range| output::to_utf16_range(src, range)),
        ),
        // RawTypst のブロックの範囲は、ほかの RawTypst の診断と同じく `src` の中の位置（03 §2.2）
        ConvertWarningKind::InvalidRawTypst { error, src } => {
            (None, output::to_utf16_range(src, error.range.clone()))
        }
        _ => (None, None),
    };
    Diagnostic {
        severity: DiagnosticSeverity::Warning,
        message: warning.to_string(),
        block_id: warning.block_id.clone(),
        math_id,
        range,
        hints: Vec::new(),
    }
}

#[cfg(test)]
mod settings_tests;

#[cfg(test)]
mod tests {
    use proptest::prelude::*;
    use std::sync::Mutex;
    use tepst_model::{
        BlockNode, BlockquoteBlock, CodeBlockNode, Document, DocumentMeta, FigureAlign,
        FigureBlock, HeadingBlock, InlineNode, ListBlock, ListItem, MathSyntax, ParagraphAlign,
        ParagraphBlock, TableBlock, TableCell, TableRow, TextMark, TitleBlock,
    };

    use typst::foundations::Bytes;
    use typst::layout::{Frame, FrameItem, Point};
    use typst::visualize::Geometry;

    use super::*;
    use crate::provider::tests::bundled_fonts;

    const PARAGRAPH: &str = "The quick brown fox jumps over the lazy dog.\n";

    fn session() -> Session {
        Session::new(
            Arc::new(bundled_fonts()),
            Arc::new(MemoryAssetProvider::new()),
            Arc::new(MemoryPackageProvider::new()),
        )
    }

    /// 図の fixtures の PNG（16x12）。
    const PNG: &[u8] = include_bytes!(
        "../../../fixtures/assets/20d31718e3eda244e797a60f6e9da45981d0c7956d9be5ca49ad81a6a9ad222c.png"
    );
    const SVG: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="teal"/></svg>"#;

    /// `assets` をメモリに置いたセッション。
    fn session_with_assets(assets: &[(&str, &[u8])]) -> Session {
        let provider = MemoryAssetProvider::new();
        for (path, data) in assets {
            provider.insert(path, Bytes::new(data.to_vec())).unwrap();
        }
        Session::new(
            Arc::new(bundled_fonts()),
            Arc::new(provider),
            Arc::new(MemoryPackageProvider::new()),
        )
    }

    fn document(body: Vec<BlockNode>) -> Document {
        Document::new(
            DocumentMeta::new("2026-10-30T02:00:00Z", "tepst/1.0.0"),
            body,
        )
    }

    fn math_block(id: &str, src: &str) -> BlockNode {
        paragraph_of(
            id,
            vec![InlineNode::Math {
                id: format!("{id}-math"),
                display: true,
                syntax: MathSyntax::Typst,
                src: src.into(),
            }],
        )
    }

    fn paragraph_of(id: &str, children: Vec<InlineNode>) -> BlockNode {
        BlockNode::Paragraph(ParagraphBlock {
            id: id.into(),
            align: None,
            children,
        })
    }

    fn paragraph(id: &str, texts: &[&str]) -> BlockNode {
        BlockNode::Paragraph(ParagraphBlock {
            id: id.into(),
            align: None,
            children: texts
                .iter()
                .map(|t| InlineNode::Text {
                    text: (*t).to_owned(),
                    marks: vec![],
                })
                .collect(),
        })
    }

    /// `Session` と同じく、同梱フォントの一覧からフォントの扱いを決めて変換する。
    fn convert(doc: &Document) -> tepst_convert::ConvertOutput {
        let world = TepstWorld::new(
            Arc::new(bundled_fonts()),
            Arc::new(MemoryAssetProvider::new()),
            Arc::new(MemoryPackageProvider::new()),
        );
        let options = ConvertOptions {
            fonts: world.font_availability(&doc.settings.text.font),
            ..ConvertOptions::default()
        };
        tepst_convert::convert(doc, &options).unwrap()
    }

    fn compile_document(session: &mut Session, source: &str) -> PagedDocument {
        session.world.set_main_text(source);
        typst::compile::<PagedDocument>(&session.world)
            .output
            .expect("escaped markup should always compile without errors")
    }

    fn extract_frame_text(frame: &Frame, out: &mut String) {
        for (_, item) in frame.items() {
            match item {
                FrameItem::Group(group) => extract_frame_text(&group.frame, out),
                FrameItem::Text(text) => out.push_str(&text.text),
                FrameItem::Shape(..)
                | FrameItem::Image(..)
                | FrameItem::Link(..)
                | FrameItem::Tag(..) => {}
            }
        }
    }

    fn collect_text_positions(frame: &Frame, offset: Point, out: &mut Vec<(f64, String)>) {
        for (pos, item) in frame.items() {
            let abs = Point::new(offset.x + pos.x, offset.y + pos.y);
            match item {
                FrameItem::Group(group) => collect_text_positions(&group.frame, abs, out),
                FrameItem::Text(text) => out.push((abs.y.to_pt(), text.text.to_string())),
                FrameItem::Shape(..)
                | FrameItem::Image(..)
                | FrameItem::Link(..)
                | FrameItem::Tag(..) => {}
            }
        }
    }

    #[test]
    fn exports_pdf_from_single_paragraph() {
        let pdf = session().export_source_pdf(PARAGRAPH).unwrap();
        assert!(pdf.starts_with(b"%PDF-"));
        // フォントが埋め込まれていること（既定のフォントで組版されたこと）
        assert!(contains(&pdf, b"/FontFile"));
    }

    #[test]
    fn exports_pdf_from_document() {
        let doc = document(vec![paragraph("p1", &["first"])]);
        let mut session = session();
        let pdf = session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert!(pdf.starts_with(b"%PDF-"));
        // 変換した Typst ソースをコンパイルしていること
        assert_eq!(session.typst_source(), convert(&doc).main_source);
    }

    #[test]
    fn output_is_deterministic() {
        // 別のセッション・同じセッションでの 2 回目のどちらでも同じバイト列になること
        let mut first = session();
        let a = first.export_source_pdf(PARAGRAPH).unwrap();
        let b = first.export_source_pdf(PARAGRAPH).unwrap();
        let c = session().export_source_pdf(PARAGRAPH).unwrap();
        assert_eq!(a, b);
        assert_eq!(a, c);
    }

    fn contains(haystack: &[u8], needle: &[u8]) -> bool {
        haystack.windows(needle.len()).any(|w| w == needle)
    }

    #[test]
    fn creation_date_is_written_only_when_document_sets_it() {
        // 既定では作成日時を入れない（OS の時刻を使わない）
        let pdf = session().export_source_pdf(PARAGRAPH).unwrap();
        assert!(!contains(&pdf, b"/CreationDate"));

        // 文書が日付を指定したときだけ入る（上の確認が圧縮などで素通りしていないことの対照）
        let source = format!(
            "#set document(date: datetime(year: 2026, month: 10, day: 30))
{PARAGRAPH}"
        );
        let pdf = session().export_source_pdf(&source).unwrap();
        assert!(contains(&pdf, b"/CreationDate"));
    }

    #[test]
    fn compile_error_has_diagnostics_with_block_position() {
        let doc = document(vec![
            paragraph("p", &["before"]),
            raw_typst(
                "r",
                "#let x = 
#unknown_function()
",
            ),
        ]);
        let err = session()
            .export_pdf(&doc, &PdfOptions::default())
            .unwrap_err();
        let TepstError::Compile { diagnostics } = err else {
            panic!("expected TepstError::Compile, got {err:?}");
        };
        assert_ne!(diagnostics, Vec::new());
        assert!(
            diagnostics
                .iter()
                .all(|d| d.block_id.as_deref() == Some("r") && d.range.is_some()),
            "{diagnostics:?}"
        );
    }

    #[test]
    fn diagnostic_without_source_map_has_no_position() {
        // ソースマップが空のときは、診断はどのブロックも指さないので、位置を持たない
        let err = session()
            .export_source_pdf("#unknown_function()")
            .unwrap_err();
        let TepstError::Compile { diagnostics } = err else {
            panic!("expected TepstError::Compile, got {err:?}");
        };
        assert_eq!(diagnostics.len(), 1);
        assert_eq!(diagnostics[0].block_id, None);
        assert_eq!(diagnostics[0].range, None);
    }

    /// サロゲートペアを含む文書。誤りは `RawTypst` の中にあり、前のブロックにもサロゲートペアがある。
    fn surrogate_pair_document() -> Document {
        document(vec![
            paragraph("p", &["𠮷野家😀"]),
            // "あいう😀" は UTF-8 で 3*3 + 4 = 13 バイト、UTF-16 で 3*1 + 2 = 5 コード単位。
            // 直後の "#unknown_fn()" の関数名 "unknown_fn" は、ブロックの中の UTF-16 で 6..16 になる
            raw_typst("r", "あいう😀#unknown_fn()"),
        ])
    }

    #[test]
    fn compile_error_converts_surrogate_pairs_to_utf16_block_range() {
        let doc = surrogate_pair_document();
        let mut session = session();
        let err = session
            .export_pdf(&doc, &PdfOptions::default())
            .unwrap_err();
        let payload = tepst_model::ErrorPayload::from(&err);
        assert_eq!(payload.code, tepst_model::ErrorCode::Compile);
        let TepstError::Compile {
            diagnostics: pdf_diagnostics,
        } = err
        else {
            panic!("expected TepstError::Compile, got {err:?}");
        };
        assert_eq!(pdf_diagnostics.len(), 1);
        assert_eq!(pdf_diagnostics[0].severity, DiagnosticSeverity::Error);
        assert_eq!(pdf_diagnostics[0].block_id.as_deref(), Some("r"));
        assert_eq!(pdf_diagnostics[0].range, Some(6..16));

        // preview・check も同じ位置を返す
        let preview = session
            .preview(&doc, &preview_options(1, true))
            .unwrap()
            .diagnostics;
        let check = session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap()
            .diagnostics;
        assert_eq!(preview, pdf_diagnostics);
        assert_eq!(check, pdf_diagnostics);
    }

    #[test]
    fn diagnostic_in_non_raw_typst_block_has_block_id_without_range() {
        // 画像の欠落の誤りは図のブロックを指す。図の出力の中の位置は文書の中の位置にならないので、範囲は持たない
        let doc = document(vec![
            paragraph("p", &["😀"]),
            BlockNode::Figure(FigureBlock {
                id: "f".into(),
                asset: "assets/missing.png".into(),
                caption: Vec::new(),
                width: None,
                align: FigureAlign::Center,
            }),
        ]);
        let diagnostics = session()
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap()
            .diagnostics;
        let errors: Vec<_> = diagnostics
            .iter()
            .filter(|d| d.severity == DiagnosticSeverity::Error)
            .collect();
        assert_eq!(errors.len(), 1, "{diagnostics:?}");
        assert_eq!(errors[0].block_id.as_deref(), Some("f"));
        assert_eq!(errors[0].range, None);
    }

    #[test]
    fn raw_typst_left_open_is_framed_and_keeps_following_blocks() {
        // 閉じないブロックコメント・文字列・raw・数式は後ろのブロックを飲み込む（ブロックコメントは診断も出ない）。
        // 変換で枠にして RawTypst のブロックを指す警告を出し、後ろのブロックを組む（#241。03 §2.5）
        let cases = [
            ("/* open", 0..2),
            ("#\"abc", 1..2),
            // 範囲は UTF-16（😀 は 2 単位）
            ("😀#\"😀", 3..4),
            ("`abc", 0..1),
            ("```abc", 0..3),
            ("$x", 0..1),
        ];
        for (src, range) in cases {
            let doc = document(vec![
                paragraph("before", &["BEFORE"]),
                raw_typst("r", src),
                paragraph("after", &["AFTER"]),
                // 後ろの出力の `"`・`` ` ``・`$` で閉じないこと
                math_block("m", "y"),
                BlockNode::CodeBlock(CodeBlockNode {
                    id: "c".into(),
                    language: None,
                    src: "q\"z`".into(),
                }),
            ]);
            let mut session = session();
            let check = session
                .check(&doc, &CheckOptions { generation: 1 })
                .unwrap();
            assert_eq!(check.page_count, Some(1), "{src:?}");
            assert_eq!(
                check.diagnostics.len(),
                1,
                "{src:?}: {:?}",
                check.diagnostics
            );
            let diagnostic = &check.diagnostics[0];
            assert_eq!(diagnostic.severity, DiagnosticSeverity::Warning);
            assert_eq!(diagnostic.block_id.as_deref(), Some("r"));
            assert_eq!(diagnostic.math_id, None);
            assert_eq!(diagnostic.range, Some(range), "{src:?}");

            // preview も同じ診断を返し、PDF も書き出せる
            let preview = session.preview(&doc, &preview_options(1, true)).unwrap();
            assert_eq!(preview.diagnostics, check.diagnostics);
            session
                .export_pdf(&doc, &PdfOptions::default())
                .unwrap_or_else(|e| panic!("{src:?}: {e:?}"));

            // 後ろのブロックが消えない。枠には書かれたソースを出す
            let compiled = session.compile(&doc, false).unwrap().document.unwrap();
            let mut text = String::new();
            for page in compiled.pages() {
                extract_frame_text(&page.frame, &mut text);
            }
            let expected = ["BEFORE", src, "AFTER", "𝑦", "q\"z`"].concat();
            assert_eq!(without_whitespace(&text), without_whitespace(&expected));
        }
    }

    #[test]
    fn block_comment_spanning_raw_typst_blocks_is_not_kept() {
        // `/*` と `*/` を別の RawTypst に書いて間のブロックを隠す書き方は、#241 から使えない（03 §2.5）。
        // 1 つ目は枠と警告になり、2 つ目の `*/` は Typst の誤りとして 2 つ目のブロックを指す
        let doc = document(vec![
            raw_typst("open", "/*"),
            paragraph("p", &["HIDDEN"]),
            raw_typst("close", "*/"),
        ]);
        let diagnostics = session()
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap()
            .diagnostics;
        let positions: Vec<_> = diagnostics
            .iter()
            .map(|d| (d.severity, d.block_id.as_deref(), d.range.clone()))
            .collect();
        assert_eq!(
            positions,
            [
                (DiagnosticSeverity::Warning, Some("open"), Some(0..2)),
                (DiagnosticSeverity::Error, Some("close"), Some(0..2)),
            ],
            "{diagnostics:?}"
        );
        assert_eq!(diagnostics[1].message, "unexpected end of block comment");
    }

    #[test]
    fn raw_typst_brackets_spanning_blocks_still_work() {
        // 括弧は検査しない。複数のブロックにまたがる書き方（RawTypst で開き、後ろの RawTypst で閉じる）は今のまま
        // 組める（#241。03 §2.5）
        let doc = document(vec![
            raw_typst("open", "#block(stroke: red)["),
            paragraph("p", &["INSIDE"]),
            raw_typst("close", "]"),
            paragraph("after", &["AFTER"]),
        ]);
        let mut session = session();
        let check = session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap();
        assert_eq!(check.diagnostics, Vec::new());
        let compiled = session.compile(&doc, false).unwrap().document.unwrap();
        let mut text = String::new();
        extract_frame_text(&compiled.pages()[0].frame, &mut text);
        assert_eq!(text, "INSIDEAFTER");

        // 閉じなければ、Typst の誤りが開いたブロックを指す（今までどおり）
        let doc = document(vec![
            raw_typst("open", "#block(stroke: red)["),
            paragraph("p", &["INSIDE"]),
        ]);
        let diagnostics = session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap()
            .diagnostics;
        assert_ne!(diagnostics, Vec::new());
        assert!(
            diagnostics
                .iter()
                .all(|d| d.severity == DiagnosticSeverity::Error
                    && d.block_id.as_deref() == Some("open")),
            "{diagnostics:?}"
        );
    }

    #[test]
    fn diagnostic_points_to_innermost_block() {
        // 引用の中の RawTypst の誤りは、引用ではなく RawTypst のブロックを指す
        let doc = document(vec![BlockNode::Blockquote(BlockquoteBlock {
            id: "q".into(),
            children: vec![paragraph("qp", &["😀"]), raw_typst("qr", "😀#unknown_fn()")],
        })]);
        let diagnostics = session()
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap()
            .diagnostics;
        assert_eq!(diagnostics.len(), 1, "{diagnostics:?}");
        assert_eq!(diagnostics[0].block_id.as_deref(), Some("qr"));
        assert_eq!(diagnostics[0].range, Some(3..13));
    }

    #[test]
    fn today_is_injected() {
        let source = "#datetime.today().display()";
        let mut session = session();
        assert!(session.export_source_pdf(source).is_err());
        session.set_today(Datetime::from_ymd(2026, 10, 30));
        assert!(session.export_source_pdf(source).is_ok());
    }

    // typst-pdf 0.15.1 は、ソフトハイフンで終わるリンクが段落の末尾にあると内部エラーになる（#168）
    #[test]
    fn links_ending_with_soft_hyphen_export_pdf() {
        let link = |url: &str, children| InlineNode::Link {
            url: url.into(),
            children,
        };
        let text = |text: &str, marks: Vec<TextMark>| InlineNode::Text {
            text: text.into(),
            marks,
        };
        let cases = [
            link("x", vec![text("a\u{ad}", vec![])]),
            link("x", vec![text("\u{ad}", vec![])]),
            link("x", vec![text("a\u{ad} ", vec![])]),
            link(
                "x",
                vec![text("a\u{ad}", vec![TextMark::Bold]), text(" ", vec![])],
            ),
            link("x", vec![text("a\u{ad}", vec![TextMark::Code])]),
            link("a\u{ad}", vec![]),
            link("x", vec![link("y", vec![text("a\u{ad}", vec![])])]),
        ];
        for case in cases {
            let doc = document(vec![paragraph_of("p", vec![case.clone()])]);
            let out = convert(&doc);
            assert!(
                session().export_source_pdf(&out.main_source).is_ok(),
                "{case:?}\n{}",
                out.main_source
            );
        }

        // 段落の途中でも、リンクの末尾で行が折れると同じエラーになる
        let doc = document(vec![paragraph_of(
            "p",
            vec![
                link("x", vec![text("aaaa\u{ad}", vec![])]),
                text("bbbbbbbb", vec![]),
            ],
        )]);
        let source = format!("#set page(width: 40pt)\n{}", convert(&doc).main_source);
        assert!(session().export_source_pdf(&source).is_ok(), "{source}");
    }

    #[test]
    fn typst_source_returns_last_source() {
        let mut session = session();
        session.export_source_pdf(PARAGRAPH).unwrap();
        assert_eq!(session.typst_source(), PARAGRAPH);
    }

    #[test]
    fn empty_paragraphs_preserve_paragraph_count_and_vertical_layout() {
        let mut session = session();

        // 途中に連続する空段落があるケース
        let doc = document(vec![
            paragraph("p1", &["first"]),
            paragraph("p2", &[""]),
            paragraph("p3", &[]),
            paragraph("p4", &["last"]),
        ]);
        let out = convert(&doc);
        assert!(session.export_source_pdf(&out.main_source).is_ok());

        let paged = compile_document(&mut session, &out.main_source);
        let mut lines = Vec::new();
        for page in paged.pages() {
            collect_text_positions(&page.frame, Point::zero(), &mut lines);
        }
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[0].1, "first");
        assert_eq!(lines[3].1, "last");
        assert!(lines[0].0 < lines[1].0);
        assert!(lines[1].0 < lines[2].0);
        assert!(lines[2].0 < lines[3].0);

        // 先頭に空段落があるケース
        let leading_empty = document(vec![paragraph("p1", &[""]), paragraph("p2", &["text"])]);
        let out_leading = convert(&leading_empty);
        let paged_leading = compile_document(&mut session, &out_leading.main_source);
        let mut leading_lines = Vec::new();
        for page in paged_leading.pages() {
            collect_text_positions(&page.frame, Point::zero(), &mut leading_lines);
        }
        assert_eq!(leading_lines.len(), 2);
        assert_eq!(leading_lines[1].1, "text");
        assert!(leading_lines[0].0 < leading_lines[1].0);
    }

    #[test]
    fn newlines_in_text_do_not_split_paragraphs_and_trailing_newline_is_trimmed_by_typst() {
        let mut session = session();

        // Text 内の末尾改行（"a\n"）は \u{a} にエスケープされ、Typst の段落組版で末尾空白として畳まれる
        let doc_trailing = document(vec![paragraph("p1", &["a\n"])]);
        let out_trailing = convert(&doc_trailing);
        // 本文はプリアンブル（03 §2.9。見出しの `#set` の行で終わる）の後に続く
        assert!(
            out_trailing
                .main_source
                .ends_with("#set heading(numbering: \"1.1\")\na\\u{a}\n")
        );
        let paged_trailing = compile_document(&mut session, &out_trailing.main_source);
        let mut text_trailing = String::new();
        for page in paged_trailing.pages() {
            extract_frame_text(&page.frame, &mut text_trailing);
        }
        assert_eq!(text_trailing, "a");

        // Text 内の連続改行（"a\n\nb"）は段落分割（parbreak）にならず 1 段落内のソフト改行（空白）になる
        let doc_double = document(vec![paragraph("p1", &["a\n\nb"])]);
        let out_double = convert(&doc_double);
        assert!(
            out_double
                .main_source
                .ends_with("#set heading(numbering: \"1.1\")\na\\u{a}\\u{a}b\n")
        );
        assert!(session.export_source_pdf(&out_double.main_source).is_ok());
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(256))]

        // 制御文字（Cc）を除いた印字可能 ASCII・全角空白・かな・漢字の文字列は、
        // Typst の構文エラーにならず、組版された PDF フレーム上のテキストが入力と完全一致する（08 §2.1）。
        #[test]
        fn printable_text_without_control_chars_compiles_and_preserves_text(
            input in "[\\x20-\\x7e\u{3000}ぁ-んァ-ヶ一-龠]{1,80}"
        ) {
            let mut session = session();
            let doc = document(vec![paragraph("p1", &[&input])]);
            let out = convert(&doc);
            prop_assert!(session.export_source_pdf(&out.main_source).is_ok());

            let paged = compile_document(&mut session, &out.main_source);
            let mut rendered = String::new();
            for page in paged.pages() {
                extract_frame_text(&page.frame, &mut rendered);
            }
            prop_assert_eq!(rendered, input);
        }

        // 制御文字（\0, \t, \n, \r, \x00..=\x1f, \x7f..=\x9f）や Unicode 行区切りを含む
        // 任意の文字列でも、決して構文エラー・コンパイルエラーにならないこと。
        #[test]
        fn any_string_including_control_characters_never_causes_compile_error(
            input in prop_oneof![
                "[\\x00-\\x9f\u{2028}\u{2029}]{0,80}",
                ".{0,60}",
            ]
        ) {
            let mut session = session();
            let doc = document(vec![paragraph("p1", &[&input])]);
            let out = convert(&doc);
            prop_assert!(session.export_source_pdf(&out.main_source).is_ok());
        }

        // マークの付いたテキストを並べても、組版されたテキストが入力をつないだものと一致する。
        // マークは `#strong[..]` などの式で出すので、式の直後の `(`・`.` のエスケープもここで確かめる
        #[test]
        fn text_runs_with_marks_compile_and_preserve_text(
            runs in prop::collection::vec(
                ("[\\x20-\\x7eぁ-ん一-龠]{1,12}", prop::collection::vec(0..4_usize, 0..4)),
                1..6,
            )
        ) {
            const MARKS: [TextMark; 4] =
                [TextMark::Bold, TextMark::Italic, TextMark::Underline, TextMark::Strike];
            let children: Vec<InlineNode> = runs
                .iter()
                .map(|(text, marks)| InlineNode::Text {
                    text: text.clone(),
                    marks: marks.iter().map(|&index| MARKS[index]).collect(),
                })
                .collect();
            let input: String = runs.iter().map(|(text, _)| text.as_str()).collect();
            let doc = document(vec![paragraph_of("p1", children)]);
            let out = convert(&doc);

            let mut session = session();
            let paged = compile_document(&mut session, &out.main_source);
            let mut rendered = String::new();
            for page in paged.pages() {
                extract_frame_text(&page.frame, &mut rendered);
            }
            prop_assert_eq!(rendered, input, "{}", out.main_source);
        }

        // 文字列リテラルに入れる値（コードブロック・`code` のマーク・リンク先・言語）は、
        // 制御文字を含むどんな文字列でもコンパイルエラーにならない
        #[test]
        fn any_string_in_string_literals_never_causes_compile_error(
            input in prop_oneof![
                "[\\x00-\\x9f\u{2028}\u{2029}]{1,40}",
                ".{1,40}",
            ]
        ) {
            let doc = document(vec![
                BlockNode::CodeBlock(CodeBlockNode {
                    id: "c".into(),
                    language: Some(input.clone()),
                    src: input.clone(),
                }),
                paragraph_of("p1", vec![
                    InlineNode::Text { text: input.clone(), marks: vec![TextMark::Code] },
                    InlineNode::Link { url: input.clone(), children: vec![] },
                ]),
            ]);
            let out = convert(&doc);
            prop_assert!(session().export_source_pdf(&out.main_source).is_ok(), "{}", out.main_source);
        }
    }

    const ALL_MARKS: [TextMark; 5] = [
        TextMark::Bold,
        TextMark::Italic,
        TextMark::Underline,
        TextMark::Strike,
        TextMark::Code,
    ];

    /// 記号を多く含むテキスト。
    const TEXT_PATTERN: &str = "[\x20-\x7eぁ-ん]{1,8}";

    fn leaf_text() -> impl Strategy<Value = InlineNode> {
        TEXT_PATTERN.prop_map(|text| InlineNode::Text {
            text,
            marks: vec![],
        })
    }

    /// マーク付きのテキスト・強制改行・リンク・脚注を混ぜたインライン。
    fn inline_strategy() -> impl Strategy<Value = InlineNode> {
        prop_oneof![
            4 => (TEXT_PATTERN, prop::collection::vec(0..ALL_MARKS.len(), 0..3)).prop_map(
                |(text, marks)| InlineNode::Text {
                    text,
                    marks: marks.into_iter().map(|index| ALL_MARKS[index]).collect(),
                }
            ),
            1 => Just(InlineNode::HardBreak),
            1 => ("[a-z:/.]{1,10}", prop::collection::vec(leaf_text(), 0..3))
                .prop_map(|(url, children)| InlineNode::Link { url, children }),
            1 => prop::collection::vec(leaf_text(), 1..3)
                .prop_map(|content| InlineNode::Footnote { content }),
        ]
    }

    /// 段落・表題・見出しを葉とし、リスト・引用で入れ子にしたブロック。
    fn block_strategy() -> impl Strategy<Value = BlockNode> {
        let inlines = || prop::collection::vec(inline_strategy(), 0..4);
        let leaf = prop_oneof![
            inlines().prop_map(|children| paragraph_of("p", children)),
            inlines().prop_map(|children| BlockNode::Title(TitleBlock {
                id: "t".into(),
                children
            })),
            (1..=6_u8, inlines()).prop_map(|(level, children)| {
                BlockNode::Heading(HeadingBlock {
                    id: "h".into(),
                    level,
                    children,
                })
            }),
        ];
        leaf.prop_recursive(3, 24, 3, |inner| {
            let items = prop::collection::vec(prop::collection::vec(inner.clone(), 0..3), 0..3)
                .prop_map(|items| ListBlock {
                    id: "l".into(),
                    items: items
                        .into_iter()
                        .map(|children| ListItem {
                            id: "i".into(),
                            children,
                        })
                        .collect(),
                });
            prop_oneof![
                items.clone().prop_map(BlockNode::BulletList),
                items.prop_map(BlockNode::OrderedList),
                prop::collection::vec(inner, 0..3).prop_map(|children| {
                    BlockNode::Blockquote(BlockquoteBlock {
                        id: "q".into(),
                        children,
                    })
                }),
            ]
        })
    }

    /// 本文に出るテキスト（文書の順）と、脚注に出るテキストを集める。空白は取り除く。
    fn collect_texts(blocks: &[BlockNode], body: &mut Vec<String>, footnotes: &mut Vec<String>) {
        fn inlines(nodes: &[InlineNode], out: &mut Vec<String>, footnotes: &mut Vec<String>) {
            for node in nodes {
                match node {
                    InlineNode::Text { text, .. } => out.push(without_whitespace(text)),
                    InlineNode::Link { children, .. } => inlines(children, out, footnotes),
                    InlineNode::Footnote { content } => {
                        let mut inner = Vec::new();
                        inlines(content, &mut inner, &mut Vec::new());
                        footnotes.extend(inner);
                    }
                    _ => {}
                }
            }
        }
        for block in blocks {
            match block {
                BlockNode::Paragraph(paragraph) => inlines(&paragraph.children, body, footnotes),
                BlockNode::Title(title) => inlines(&title.children, body, footnotes),
                BlockNode::Heading(heading) => inlines(&heading.children, body, footnotes),
                BlockNode::BulletList(list) | BlockNode::OrderedList(list) => {
                    for item in &list.items {
                        collect_texts(&item.children, body, footnotes);
                    }
                }
                BlockNode::Blockquote(quote) => collect_texts(&quote.children, body, footnotes),
                _ => {}
            }
        }
    }

    fn without_whitespace(text: &str) -> String {
        text.chars().filter(|c| !c.is_whitespace()).collect()
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(64))]

        // 見出し・リストの項目・引用・リンク・脚注の中や、`#linebreak()`・`#footnote[..]` の直後に置いた
        // テキストも、構文エラーにならず、組版後のテキストに入力のとおり（文書の順に）現れる（08 §2.1）。
        // リストの記号や脚注の番号が間に入るので、各テキストが順に部分文字列として現れることを確かめる
        #[test]
        fn nested_text_nodes_compile_and_preserve_text(
            body in prop::collection::vec(block_strategy(), 1..4)
        ) {
            let doc = document(body);
            let out = convert(&doc);
            let mut session = session();
            session.world.set_main_text(&out.main_source);
            let paged = typst::compile::<PagedDocument>(&session.world).output;
            prop_assert!(paged.is_ok(), "{:?}\n{}", paged.err(), out.main_source);
            let Ok(paged) = paged else { unreachable!() };

            let mut rendered = String::new();
            for page in paged.pages() {
                extract_frame_text(&page.frame, &mut rendered);
            }
            let rendered = without_whitespace(&rendered);

            let (mut texts, mut footnotes) = (Vec::new(), Vec::new());
            collect_texts(&doc.body, &mut texts, &mut footnotes);
            let mut rest = rendered.as_str();
            for text in texts.iter().filter(|text| !text.is_empty()) {
                let found = rest.find(text.as_str());
                prop_assert!(found.is_some(), "{text:?} が {rendered:?} に無い\n{}", out.main_source);
                let Some(index) = found else { unreachable!() };
                rest = &rest[index + text.len()..];
            }
            for text in footnotes.iter().filter(|text| !text.is_empty()) {
                prop_assert!(rendered.contains(text.as_str()), "脚注 {text:?}\n{}", out.main_source);
            }
        }
    }

    // テキスト系のノードをすべて含む文書・未知のノードを含む文書・数式と表を含む文書が、どれも組版できる
    #[test]
    fn exports_text_nodes_and_unknown_nodes_fixtures() {
        for json in [
            include_str!("../../tepst-model/tests/fixtures/v1/text-nodes.json"),
            include_str!("../../tepst-model/tests/fixtures/v1/unknown-nodes.json"),
        ] {
            let doc = tepst_model::load(json).unwrap();
            if let Err(err) = session().export_pdf(&doc, &PdfOptions::default()) {
                panic!("{err:?}\n{}", convert(&doc).main_source);
            }
        }

        // 図の画像（PNG と SVG）をアセットから読み、図も含めて組版できる
        let doc = tepst_model::load(include_str!(
            "../../tepst-model/tests/fixtures/v1/math-figure-table.json"
        ))
        .unwrap();
        let mut s = session_with_assets(&[
            ("assets/fig1.png", PNG),
            ("assets/fig2.svg", SVG.as_bytes()),
        ]);
        if let Err(err) = s.export_pdf(&doc, &PdfOptions::default()) {
            panic!("{err:?}\n{}", convert(&doc).main_source);
        }
        let paged = compile_document(&mut s, &convert(&doc).main_source);
        let mut rendered = String::new();
        let mut images = 0;
        for page in paged.pages() {
            extract_frame_text(&page.frame, &mut rendered);
            images += count_images(&page.frame);
        }
        assert!(rendered.contains("結合した見出し"));
        assert_eq!(images, 2);
    }

    fn count_images(frame: &Frame) -> usize {
        frame
            .items()
            .map(|(_, item)| match item {
                FrameItem::Group(group) => count_images(&group.frame),
                FrameItem::Image(..) => 1,
                FrameItem::Shape(..)
                | FrameItem::Text(..)
                | FrameItem::Link(..)
                | FrameItem::Tag(..) => 0,
            })
            .sum()
    }

    /// 最初の画像と最初のテキストの、ページの左端からの x 座標（pt）。
    fn first_image_and_text_x(frame: &Frame, offset: Point, out: &mut (Option<f64>, Option<f64>)) {
        for (pos, item) in frame.items() {
            let abs = Point::new(offset.x + pos.x, offset.y + pos.y);
            match item {
                FrameItem::Group(group) => first_image_and_text_x(&group.frame, abs, out),
                FrameItem::Image(..) => {
                    out.0.get_or_insert(abs.x.to_pt());
                }
                FrameItem::Text(..) => {
                    out.1.get_or_insert(abs.x.to_pt());
                }
                FrameItem::Shape(..) | FrameItem::Link(..) | FrameItem::Tag(..) => {}
            }
        }
    }

    // 図の揃えが画像とキャプションの両方に効く
    #[test]
    fn figure_alignment_moves_image_and_caption() {
        let positions = |align| {
            let doc = document(vec![BlockNode::Figure(FigureBlock {
                id: "f".into(),
                asset: "assets/a.png".into(),
                width: None,
                align,
                caption: vec![InlineNode::Text {
                    text: "cap".into(),
                    marks: vec![],
                }],
            })]);
            let source = convert(&doc).main_source;
            let paged =
                compile_document(&mut session_with_assets(&[("assets/a.png", PNG)]), &source);
            let mut found = (None, None);
            first_image_and_text_x(&paged.pages()[0].frame, Point::zero(), &mut found);
            let (Some(image), Some(text)) = found else {
                panic!("画像とキャプションがあるはず\n{source}");
            };
            (image, text)
        };
        let (left_shape, left_text) = positions(FigureAlign::Left);
        let (center_shape, center_text) = positions(FigureAlign::Center);
        let (right_shape, right_text) = positions(FigureAlign::Right);
        assert!(
            left_shape < center_shape && center_shape < right_shape,
            "{left_shape} {center_shape} {right_shape}"
        );
        assert!(
            left_text < center_text && center_text < right_text,
            "{left_text} {center_text} {right_text}"
        );
    }

    // キャプションの無い図（強制改行だけのキャプションを含む）は番号を進めない。
    // 左・右の揃えの `#show figure` の中でも、無い → 有る → 無い → 有る の順で番号が 1・2 になる（#505）
    #[test]
    fn figures_without_caption_are_not_numbered() {
        let figure = |id: &str, align, caption: Vec<InlineNode>| {
            BlockNode::Figure(FigureBlock {
                id: id.into(),
                asset: "assets/a.png".into(),
                width: Some("10%".into()),
                align,
                caption,
            })
        };
        let caption = |text: &str| {
            vec![InlineNode::Text {
                text: text.into(),
                marks: vec![],
            }]
        };
        let doc = document(vec![
            figure("f1", FigureAlign::Left, vec![]),
            figure("f2", FigureAlign::Center, caption("Alpha")),
            figure("f3", FigureAlign::Right, vec![InlineNode::HardBreak]),
            figure("f4", FigureAlign::Right, caption("Beta")),
        ]);
        let source = convert(&doc).main_source;
        let paged = compile_document(&mut session_with_assets(&[("assets/a.png", PNG)]), &source);
        let mut rendered = String::new();
        for page in paged.pages() {
            extract_frame_text(&page.frame, &mut rendered);
        }
        let rendered = without_whitespace(&rendered);
        assert_eq!(rendered, "図1:Alpha図2:Beta", "{source}");
    }

    // 段落の揃えの `#set` ルールが、その段落だけに効く
    #[test]
    fn paragraph_alignment_applies_only_to_the_paragraph() {
        let aligned = |id: &str, text: &str, align| {
            BlockNode::Paragraph(ParagraphBlock {
                id: id.into(),
                align,
                children: vec![InlineNode::Text {
                    text: text.into(),
                    marks: vec![],
                }],
            })
        };
        let doc = document(vec![
            aligned("p1", "left", Some(ParagraphAlign::Left)),
            aligned("p2", "right", Some(ParagraphAlign::Right)),
            aligned("p3", "default", None),
        ]);
        let mut session = session();
        let paged = compile_document(&mut session, &convert(&doc).main_source);
        let mut xs = Vec::new();
        collect_text_x(&paged.pages()[0].frame, Point::zero(), &mut xs);
        let x_of = |text: &str| xs.iter().find(|(_, t)| t == text).map(|(x, _)| *x).unwrap();
        assert!(x_of("right") > x_of("left") + 100.0);
        assert!((x_of("default") - x_of("left")).abs() < 0.01);
    }

    /// `rows` を行とする表。セルの中身は 1 つの段落にする。
    fn table(id: &str, header_rows: u32, rows: &[&[&str]]) -> BlockNode {
        let rows = rows
            .iter()
            .enumerate()
            .map(|(row, cells)| TableRow {
                id: format!("{id}-r{row}"),
                cells: cells
                    .iter()
                    .enumerate()
                    .map(|(column, text)| TableCell {
                        id: format!("{id}-c{row}-{column}"),
                        col_span: 1,
                        row_span: 1,
                        children: vec![paragraph(&format!("{id}-p{row}-{column}"), &[text])],
                    })
                    .collect(),
            })
            .collect();
        BlockNode::Table(TableBlock {
            id: id.into(),
            header_rows,
            header_columns: 0,
            rows,
        })
    }

    /// 1 行 1 列の表。セルの中身は `children`。
    fn single_cell_table(id: &str, children: Vec<BlockNode>) -> BlockNode {
        BlockNode::Table(TableBlock {
            id: id.into(),
            header_rows: 0,
            header_columns: 0,
            rows: vec![TableRow {
                id: format!("{id}-r"),
                cells: vec![TableCell {
                    id: format!("{id}-c"),
                    col_span: 1,
                    row_span: 1,
                    children,
                }],
            }],
        })
    }

    /// 文書を組み、ページごとに、文字列とその左端の x 座標を返す。
    fn text_x_by_page(doc: &Document) -> Vec<Vec<(f64, String)>> {
        let paged = compile_document(&mut session(), &convert(doc).main_source);
        paged
            .pages()
            .iter()
            .map(|page| {
                let mut xs = Vec::new();
                collect_text_x(&page.frame, Point::zero(), &mut xs);
                xs
            })
            .collect()
    }

    fn x_of(xs: &[(f64, String)], text: &str) -> f64 {
        xs.iter()
            .find(|(_, t)| t == text)
            .map_or_else(|| panic!("{text} が無い: {xs:?}"), |(x, _)| *x)
    }

    /// 2 つの x 座標が同じ（組版の丸めの範囲）か。
    fn same_x(a: f64, b: f64) -> bool {
        (a - b).abs() < 0.01
    }

    /// 図形（表の罫線）の両端の x 座標を集める。
    fn collect_shape_x(frame: &Frame, offset: Point, out: &mut Vec<f64>) {
        for (pos, item) in frame.items() {
            let abs = offset + *pos;
            match item {
                FrameItem::Group(group) => collect_shape_x(&group.frame, abs, out),
                FrameItem::Shape(shape, _) => {
                    let x = abs.x.to_pt();
                    out.push(x);
                    if let Geometry::Line(end) = shape.geometry {
                        out.push(x + end.x.to_pt());
                    }
                }
                FrameItem::Text(..)
                | FrameItem::Image(..)
                | FrameItem::Link(..)
                | FrameItem::Tag(..) => {}
            }
        }
    }

    // 表は中央に置き、セルの文字は左のままにする（03 §2.6。#497）
    #[test]
    fn table_is_centered_and_cell_text_stays_at_start() {
        let doc = document(vec![
            paragraph("before", &["before"]),
            table("t", 0, &[&["a", "wide wide wide"], &["wide wide", "b"]]),
            paragraph("after", &["after"]),
        ]);
        let source = convert(&doc).main_source;
        let paged = compile_document(&mut session(), &source);
        let frame = &paged.pages()[0].frame;
        let mut xs = Vec::new();
        collect_text_x(frame, Point::zero(), &mut xs);
        // 列の中では左端がそろい、前後の段落の揃えは変わらない
        assert!(same_x(x_of(&xs, "a"), x_of(&xs, "wide wide")), "{xs:?}");
        assert!(
            same_x(x_of(&xs, "b"), x_of(&xs, "wide wide wide")),
            "{xs:?}"
        );
        assert!(same_x(x_of(&xs, "before"), x_of(&xs, "after")), "{xs:?}");
        assert!(x_of(&xs, "a") > x_of(&xs, "before") + 100.0, "{xs:?}");

        // 表の中心は、版面（余白は左右とも同じ）の中心にある
        let mut shapes = Vec::new();
        collect_shape_x(frame, Point::zero(), &mut shapes);
        let left = shapes.iter().copied().fold(f64::INFINITY, f64::min);
        let right = shapes.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let center = frame.width().to_pt() / 2.0;
        assert!(
            same_x(f64::midpoint(left, right), center),
            "{left} {right} {center}"
        );

        // 縦の位置（段落との空き）は、囲みの無い表と同じ
        let bare = source
            .replace("#align(center, block(align(start, table(", "#table(")
            .replace("))))", ")");
        assert!(bare.contains("\n#table("), "{bare}");
        let mut ys = Vec::new();
        collect_text_positions(frame, Point::zero(), &mut ys);
        let paged = compile_document(&mut session(), &bare);
        let mut bare_ys = Vec::new();
        collect_text_positions(&paged.pages()[0].frame, Point::zero(), &mut bare_ys);
        assert_eq!(ys, bare_ys);
    }

    // セルの中の段落の揃えが効き、書いていない段落と両端揃えは左のまま
    #[test]
    fn paragraph_alignment_works_in_table_cells() {
        let aligned = |text: &str, align| {
            BlockNode::Paragraph(ParagraphBlock {
                id: format!("p-{text}"),
                align,
                children: vec![InlineNode::Text {
                    text: text.into(),
                    marks: vec![],
                }],
            })
        };
        let wide = "wide-wide-wide-wide-wide";
        let doc = document(vec![single_cell_table(
            "t",
            vec![
                aligned(wide, None),
                aligned("none", None),
                aligned("left", Some(ParagraphAlign::Left)),
                aligned("center", Some(ParagraphAlign::Center)),
                aligned("right", Some(ParagraphAlign::Right)),
                aligned("justify", Some(ParagraphAlign::Justify)),
            ],
        )]);
        let pages = text_x_by_page(&doc);
        let x = |text| x_of(&pages[0], text);
        for text in ["none", "left", "justify"] {
            assert!(same_x(x(text), x(wide)), "{text}: {:?}", pages[0]);
        }
        assert!(x("center") > x(wide) + 10.0, "{:?}", pages[0]);
        assert!(x("right") > x("center") + 10.0, "{:?}", pages[0]);
    }

    // 表がページをまたぎ、見出し行がページごとに繰り返される
    #[test]
    fn table_breaks_across_pages_and_repeats_header() {
        let texts: Vec<String> = (0..120).map(|n| format!("row{n}")).collect();
        let mut rows: Vec<Vec<&str>> = vec![vec!["head", "wide wide wide"]];
        rows.extend(texts.iter().map(|text| vec![text.as_str(), "b"]));
        let rows: Vec<&[&str]> = rows.iter().map(Vec::as_slice).collect();
        let pages = text_x_by_page(&document(vec![table("t", 1, &rows)]));
        assert!(pages.len() >= 3, "{}", pages.len());
        let head = x_of(&pages[0], "head");
        for xs in &pages {
            assert_eq!(xs.iter().filter(|(_, t)| t == "head").count(), 1);
            assert!(same_x(x_of(xs, "head"), head), "{xs:?}");
        }
        // 行が欠けたり重なったりしない
        let body: Vec<&str> = pages
            .iter()
            .flatten()
            .map(|(_, t)| t.as_str())
            .filter(|t| t.starts_with("row"))
            .collect();
        assert_eq!(body, texts);
    }

    // 引用・リストの項目・表のセルの中の表も、セルの文字を左のまま組み、ソースマップが引ける
    #[test]
    fn table_in_containers_compiles_with_source_map() {
        let inner = || table("t", 1, &[&["head", "wide wide wide"], &["a", "b"]]);
        let list = |children| ListBlock {
            id: "list".into(),
            items: vec![ListItem {
                id: "item".into(),
                children,
            }],
        };
        let quote = |children| {
            BlockNode::Blockquote(BlockquoteBlock {
                id: "quote".into(),
                children,
            })
        };
        let text = || paragraph("p", &["text"]);
        // 引用と表のセルは中身の幅に縮むので、残りの幅の中央に来るのは、それらの外のリストの項目だけ（03 §2.6）
        let cases = [
            (
                "bullet",
                BlockNode::BulletList(list(vec![inner(), text()])),
                true,
            ),
            (
                "ordered",
                BlockNode::OrderedList(list(vec![inner(), text()])),
                true,
            ),
            (
                "bullet-after-text",
                BlockNode::BulletList(list(vec![text(), inner()])),
                true,
            ),
            ("quote", quote(vec![text(), inner()]), false),
            (
                "quote-list",
                quote(vec![BlockNode::BulletList(list(vec![inner(), text()]))]),
                false,
            ),
            (
                "cell",
                single_cell_table("outer", vec![inner(), text()]),
                false,
            ),
            (
                "cell-list",
                single_cell_table(
                    "outer",
                    vec![BlockNode::BulletList(list(vec![inner(), text()]))],
                ),
                false,
            ),
        ];
        for (name, block, is_centered) in cases {
            let doc = document(vec![paragraph("before", &["before"]), block]);
            let output = convert(&doc);
            let source_of = |id: &str| {
                let entry = output
                    .source_map
                    .entries()
                    .iter()
                    .find(|entry| entry.node_id == id)
                    .unwrap_or_else(|| panic!("{name}: {id} が無い"));
                &output.main_source[entry.byte_range.clone()]
            };
            assert_eq!(
                source_of("t"),
                concat!(
                    "#align(center, block(align(start, table(columns: 2, ",
                    "table.header([#set text(weight: \"bold\")\nhead], ",
                    "[#set text(weight: \"bold\")\nwide wide wide]), [a], [b]))))"
                ),
                "{name}"
            );
            assert_eq!(source_of("t-c1-0"), "a", "{name}");
            assert_eq!(source_of("t-p1-1"), "b", "{name}");

            let paged = compile_document(&mut session(), &output.main_source);
            let frame = &paged.pages()[0].frame;
            let mut xs = Vec::new();
            collect_text_x(frame, Point::zero(), &mut xs);
            assert!(same_x(x_of(&xs, "a"), x_of(&xs, "head")), "{name}: {xs:?}");
            assert!(
                same_x(x_of(&xs, "b"), x_of(&xs, "wide wide wide")),
                "{name}: {xs:?}"
            );
            if is_centered {
                // 項目の本文の左端から、版面の右端（余白は左右とも同じ）までの中央
                let mut shapes = Vec::new();
                collect_shape_x(frame, Point::zero(), &mut shapes);
                let left = shapes.iter().copied().fold(f64::INFINITY, f64::min);
                let right = shapes.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                let body_right = frame.width().to_pt() - x_of(&xs, "before");
                assert!(
                    same_x(left + right, x_of(&xs, "text") + body_right),
                    "{name}: {left} {right} {xs:?}"
                );
            } else {
                // 入れ物が表の幅に縮むので、表の左端（セルの余白 5pt の外側）は入れ物の中身の左端にある
                assert!(
                    same_x(x_of(&xs, "a") - 5.0, x_of(&xs, "text")),
                    "{name}: {xs:?}"
                );
            }
        }
    }

    // RawTypst で書いた表の揃えの設定は、セルの文字には効き、表の位置（中央）には効かない
    #[test]
    fn raw_typst_table_alignment_applies_to_cell_text_only() {
        let body = |src: &str| {
            let rows: &[&[&str]] = &[&["a"], &["wide wide wide"]];
            let doc = document(vec![raw_typst("raw", src), table("t", 0, rows)]);
            text_x_by_page(&doc).remove(0)
        };
        let default = body("");
        for src in [
            "#set table(align: right)",
            "#show table: set align(right)",
            "#show table.cell: set align(right)",
        ] {
            let xs = body(src);
            let wide = x_of(&xs, "wide wide wide");
            assert!(x_of(&xs, "a") > wide + 10.0, "{src}: {xs:?}");
            assert!(
                same_x(wide, x_of(&default, "wide wide wide")),
                "{src}: {xs:?}"
            );
        }
    }

    #[test]
    fn typesets_rest_of_document_when_math_has_syntax_errors() {
        // 構文の誤った式・`#` を含む式は枠になり、文書の他の部分と正しい式は組版される（03 §2.1、08 §2.1）
        let math_inline = |src: &str| InlineNode::Math {
            id: "math-inline".into(),
            display: false,
            syntax: MathSyntax::Typst,
            src: src.to_owned(),
        };
        let doc = document(vec![
            paragraph_of(
                "p",
                vec![
                    InlineNode::Text {
                        text: "before".into(),
                        marks: vec![],
                    },
                    math_inline("a$ b $c"),
                    math_inline(r#"#panic("x")"#),
                    math_inline("x^2"),
                ],
            ),
            math_block("m1", "x // $"),
            math_block("m2", "sum_(k=1)^n k"),
            paragraph("q", &["after"]),
        ]);
        let converted = convert(&doc);
        assert_eq!(converted.warnings.len(), 3);
        let mut session = session();
        let paged = compile_document(&mut session, &converted.main_source);
        let mut text = String::new();
        extract_frame_text(&paged.pages()[0].frame, &mut text);
        assert!(text.contains("before"), "{text}");
        assert!(text.contains("after"), "{text}");
        // 枠には書かれた式を表示する
        assert!(text.contains("a$ b $c"), "{text}");
        // 正しい式は組版される（Σ）
        assert!(text.contains('∑'), "{text}");
    }

    #[test]
    fn isolates_runtime_math_errors_in_all_document_operations() {
        let doc = document(vec![
            paragraph("before", &["before"]),
            paragraph_of(
                "p",
                vec![
                    InlineNode::Math {
                        id: "m-inline-1".into(),
                        display: false,
                        syntax: MathSyntax::Typst,
                        src: " α + alp".into(),
                    },
                    InlineNode::Link {
                        url: "https://example.com".into(),
                        children: vec![InlineNode::Math {
                            id: "m-inline-2".into(),
                            display: false,
                            syntax: MathSyntax::Latex,
                            src: r"\foo{x}".into(),
                        }],
                    },
                ],
            ),
            BlockNode::Blockquote(BlockquoteBlock {
                id: "q".into(),
                children: vec![math_block("m", "frac(1)")],
            }),
            math_block("display-range", " α + alp"),
            math_block("valid", "sum_(k=1)^n k"),
            paragraph("after", &["after"]),
        ]);
        let mut session = session();
        let preview = session.preview(&doc, &preview_options(1, true)).unwrap();
        assert_eq!(preview.pages.len(), 1);
        let check = session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap();
        assert!(check.page_count.is_some());
        assert_eq!(preview.diagnostics, check.diagnostics);
        assert_eq!(check.diagnostics.len(), 4, "{:?}", check.diagnostics);
        assert!(
            check
                .diagnostics
                .iter()
                .all(|d| d.severity == DiagnosticSeverity::Warning)
        );
        assert_eq!(check.diagnostics[0].block_id.as_deref(), Some("p"));
        assert_eq!(check.diagnostics[0].math_id.as_deref(), Some("m-inline-1"));
        assert_eq!(check.diagnostics[0].range, Some(5..8));
        assert_eq!(check.diagnostics[1].math_id.as_deref(), Some("m-inline-2"));
        assert_eq!(check.diagnostics[1].range, None);
        assert_eq!(check.diagnostics[2].block_id.as_deref(), Some("m"));
        assert_eq!(check.diagnostics[2].math_id.as_deref(), Some("m-math"));
        // ディスプレイの区切り 2 バイトを除き、元の先頭空白と α の UTF-16 位置に戻す。
        assert_eq!(
            check.diagnostics[3].block_id.as_deref(),
            Some("display-range")
        );
        assert_eq!(
            check.diagnostics[3].math_id.as_deref(),
            Some("display-range-math")
        );
        assert_eq!(check.diagnostics[3].range, Some(5..8));
        assert!(
            session
                .export_pdf(&doc, &PdfOptions::default())
                .unwrap()
                .starts_with(b"%PDF-")
        );
        let source = session.typst_source().to_owned();
        let paged = compile_document(&mut session, &source);
        let mut text = String::new();
        for page in paged.pages() {
            extract_frame_text(&page.frame, &mut text);
        }
        for expected in ["before", "after", "alp", "frac(1)", "∑"] {
            assert!(text.contains(expected), "{expected}: {text}");
        }
    }

    #[test]
    fn successful_document_preserves_math_that_needs_document_definitions() {
        let doc = document(vec![
            raw_typst("r", "#let custom = 42"),
            math_block("m", "custom"),
        ]);
        let mut session = session();
        assert_eq!(
            session
                .check(&doc, &CheckOptions { generation: 1 })
                .unwrap()
                .diagnostics,
            []
        );
        assert!(session.typst_source().contains("$ custom $"));
        session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert!(session.typst_source().contains("$ custom $"));
    }

    #[test]
    fn retry_keeps_non_math_errors_and_recovers_after_correction() {
        let mut session = session();
        let doc = document(vec![
            raw_typst("r", "#unknown_fn()"),
            math_block("m", "alp"),
        ]);
        let preview = session.preview(&doc, &preview_options(1, true)).unwrap();
        assert_eq!(preview.pages.len(), 0);
        assert!(preview.diagnostics.iter().any(
            |d| d.severity == DiagnosticSeverity::Warning && d.block_id.as_deref() == Some("m")
        ));
        assert!(
            preview
                .diagnostics
                .iter()
                .any(|d| d.severity == DiagnosticSeverity::Error
                    && d.block_id.as_deref() == Some("r"))
        );
        assert_eq!(
            session
                .check(&doc, &CheckOptions { generation: 1 })
                .unwrap()
                .page_count,
            None
        );
        assert!(matches!(
            session.export_pdf(&doc, &PdfOptions::default()),
            Err(TepstError::Compile { .. })
        ));
        let fixed = document(vec![math_block("m", "alpha")]);
        let preview = session.preview(&fixed, &preview_options(2, false)).unwrap();
        assert_eq!(preview.pages.len(), 1);
        assert_eq!(preview.diagnostics, []);
        assert!(session.typst_source().contains("$ alpha $"));
        session.export_pdf(&fixed, &PdfOptions::default()).unwrap();
    }

    #[test]
    fn document_dependent_math_recovers_when_other_math_is_fixed() {
        let mut session = session();
        let doc = document(vec![
            raw_typst("r", "#let custom = 42"),
            math_block("m", "custom"),
            math_block("bad", "alp"),
        ]);
        let result = session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap();
        assert!(result.page_count.is_some());
        // 全体失敗時の単体検査では文書内でだけ組める式も枠になる（03 §2.1）。
        assert_eq!(result.diagnostics.len(), 2);
        let fixed = document(vec![
            raw_typst("r", "#let custom = 42"),
            math_block("m", "custom"),
            math_block("bad", "alpha"),
        ]);
        let result = session
            .check(&fixed, &CheckOptions { generation: 2 })
            .unwrap();
        assert!(result.page_count.is_some());
        assert_eq!(result.diagnostics, []);
        assert!(session.typst_source().contains("$ custom $"));
    }

    // 手動の性能計測用。通常のテストには時間のしきい値を置かない。
    #[test]
    #[ignore = "式の多い文書の失敗時の時間を手動で計測する"]
    #[expect(clippy::print_stderr, reason = "手動の性能計測の結果を記録する")]
    fn measure_runtime_math_recovery() {
        use std::time::Instant;
        for count in [100, 500] {
            for invalid in [false, true] {
                let doc = document(
                    (0..count)
                        .map(|i| {
                            let src = if invalid && i == count / 2 {
                                "alp".to_owned()
                            } else {
                                format!("frac({}, 2) + x^2", i + 1)
                            };
                            math_block(&format!("m{i}"), &src)
                        })
                        .collect(),
                );
                let mut session = session();
                let start = Instant::now();
                let result = session
                    .check(&doc, &CheckOptions { generation: 1 })
                    .unwrap();
                let cold = start.elapsed();
                assert!(result.page_count.is_some());
                let mut times = Vec::new();
                for _ in 0..5 {
                    let start = Instant::now();
                    session
                        .check(&doc, &CheckOptions { generation: 1 })
                        .unwrap();
                    times.push(start.elapsed());
                }
                times.sort();
                eprintln!(
                    "count={count}, invalid={invalid}, first={cold:?}, warm_median={:?}",
                    times[2]
                );
            }
        }
    }

    #[test]
    fn frames_math_reaching_standard_library_through_std() {
        // `#` を書かずに `std` から標準ライブラリを呼ぶ式も、実行せずに枠にする（03 §2.7、#77）
        for src in [
            r#"std.eval("1 + 1")"#,
            r#"std.eval("panic(\"boom\")")"#,
            r#"std.panic("boom")"#,
            r#"std.read("/main.typ")"#,
            r#"std.eval("read(\"/main.typ\")")"#,
            r#"std.eval("[*bold* text]", mode: "markup")"#,
            r#"std.image("assets/x.png")"#,
        ] {
            let doc = document(vec![math_block("m", src)]);
            let converted = convert(&doc);
            assert!(
                matches!(
                    converted.warnings.as_slice(),
                    [tepst_convert::ConvertWarning {
                        kind: tepst_convert::ConvertWarningKind::InvalidMath { error, .. },
                        ..
                    }] if error.kind == tepst_convert::MathErrorKind::CodeNotAllowed
                ),
                "{src:?}: {:?}",
                converted.warnings
            );
            // 実行されないので、`panic` もファイルの読み込みも起きずに PDF を出力できる
            let mut session = session();
            let pdf = session.export_pdf(&doc, &PdfOptions::default());
            assert!(pdf.is_ok(), "{src:?}: {pdf:?}");
            let paged = compile_document(&mut session, &converted.main_source);
            let mut text = String::new();
            extract_frame_text(&paged.pages()[0].frame, &mut text);
            // 枠には書かれた式をそのまま表示する
            assert!(text.contains("std."), "{src:?}: {text}");
        }
    }

    // `convert_math` が手書きの式で `#` と `std` だけを禁止すれば足りるのは、Typst 0.15.1 の次の 2 点による
    // （03 §2.7）。Typst を上げてこれが変わったら、次の 2 つのテストが落ちる。そのときは数式の中の新しい入口を
    // 確かめ直してから、一覧を更新する
    // - 数式のスコープ（`math` モジュール）に、コードを実行したりファイルを読んだりする関数が無い
    // - 数式の名前の解決は、数式のスコープに無い名前のうち `std` だけを標準ライブラリに結び付ける

    /// 数式のスコープにある関数（数式の要素と、書体・大きさの関数）。どれも中に定義（`#[scope]`）を持たない。
    const MATH_SCOPE_FUNCS: &[&str] = &[
        "abs",
        "accent",
        "attach",
        "bb",
        "binom",
        "bold",
        "cal",
        "cancel",
        "cases",
        "class",
        "display",
        "equation",
        "frac",
        "frak",
        "inline",
        "italic",
        "limits",
        "lr",
        "mat",
        "mid",
        "mono",
        "norm",
        "op",
        "overbrace",
        "overbracket",
        "overline",
        "overparen",
        "overshell",
        "primes",
        "root",
        "round",
        "sans",
        "scr",
        "script",
        "scripts",
        "serif",
        "sqrt",
        "sscript",
        "stretch",
        "text",
        "underbrace",
        "underbracket",
        "underline",
        "underparen",
        "undershell",
        "upright",
        "vec",
    ];

    /// 数式のスコープにある中身（演算子名と空白）。
    const MATH_SCOPE_CONTENTS: &[&str] = &[
        "Dif", "Pr", "arccos", "arcsin", "arctan", "arg", "cos", "cosh", "cot", "coth", "csc",
        "csch", "ctg", "deg", "det", "dif", "dim", "exp", "gcd", "hom", "id", "im", "inf", "ker",
        "lcm", "lg", "lim", "liminf", "limsup", "ln", "log", "max", "med", "min", "mod", "quad",
        "sec", "sech", "sin", "sinc", "sinh", "sup", "tan", "tanh", "tg", "thick", "thin", "tr",
        "wide",
    ];

    /// 数式のスコープにあるモジュール（codex の記号のまとまり。中身は記号とモジュールだけ）。
    const MATH_SCOPE_MODULES: &[&str] = &["control", "gender"];

    /// `scope` の中身が、記号と、記号だけを持つモジュールだけか。違うものがあれば、その名前と型を返す。
    fn check_only_symbols(scope: &typst::foundations::Scope) -> Result<(), String> {
        use typst::foundations::Value;
        for (name, binding) in scope.iter() {
            match binding.read() {
                Value::Symbol(_) => {}
                Value::Module(module) => check_only_symbols(module.scope())?,
                value => return Err(format!("{name}: {}", value.ty())),
            }
        }
        Ok(())
    }

    #[test]
    fn math_scope_has_no_entry_to_code_execution() {
        use typst::foundations::Value;
        use typst::{Library, LibraryExt};

        let library = Library::default();
        let mut funcs = Vec::new();
        let mut contents = Vec::new();
        let mut modules = Vec::new();
        for (name, binding) in library.math.scope().iter() {
            match binding.read() {
                // 記号は数が多く（codex の版で増える）、評価しても記号にしかならないので一覧にしない
                Value::Symbol(_) => {}
                Value::Func(func) => {
                    let defs = func.scope().map_or(0, |scope| scope.iter().count());
                    assert_eq!(defs, 0, "数式のスコープの関数 {name} が定義を持つ");
                    funcs.push(name.to_string());
                }
                Value::Content(_) => contents.push(name.to_string()),
                Value::Module(module) => {
                    check_only_symbols(module.scope())
                        .unwrap_or_else(|other| panic!("モジュール {name} の中の {other}"));
                    modules.push(name.to_string());
                }
                value => panic!("数式のスコープに想定外の値 {name}: {}", value.ty()),
            }
        }
        let sorted = |list: &[&str]| {
            let mut list: Vec<String> = list.iter().map(|name| (*name).to_owned()).collect();
            list.sort_unstable();
            list
        };
        for list in [&mut funcs, &mut contents, &mut modules] {
            list.sort_unstable();
        }
        assert_eq!(funcs, sorted(MATH_SCOPE_FUNCS));
        assert_eq!(contents, sorted(MATH_SCOPE_CONTENTS));
        assert_eq!(modules, sorted(MATH_SCOPE_MODULES));
        // `std` 自身は数式のスコープに無く、`get_in_math` が特別に結び付ける
        assert!(library.math.scope().get("std").is_none());
    }

    #[test]
    fn math_does_not_fall_back_to_global_scope() {
        // `std` を付けない大域の名前は、数式からは `unknown variable` になる（評価で失敗し、実行されない）
        let mut session = session();
        for call in [
            r#"eval("1")"#,
            r#"read("/main.typ")"#,
            // `image` は数式では記号（⊷）なので、ここには入れない
            r#"plugin("x.wasm")"#,
            r#"json("x.json")"#,
            r#"panic("boom")"#,
            "sys.version",
            "math.frac(1, 2)",
            "sym.arrow",
        ] {
            for source in [format!("A${call}$B"), format!("$ {call} $")] {
                session.world.set_main_text(&source);
                let errors = typst::compile::<PagedDocument>(&session.world)
                    .output
                    .expect_err(&source);
                assert!(
                    errors
                        .iter()
                        .all(|error| error.message.starts_with("unknown variable")),
                    "{source:?}: {errors:?}"
                );
            }
        }
        // `std` からは届く。これが `convert_math` が `std` を禁止する理由である（解決のしかたが変われば落ちる）
        // （同梱フォントには Typst の組み込みの数式のフォントが無いので、数式のフォントを指定する）
        session.world.set_main_text(
            "#show math.equation: set text(font: \"XITS Math\")\n$ std.eval(\"1 + 1\") $",
        );
        assert!(
            typst::compile::<PagedDocument>(&session.world)
                .output
                .is_ok()
        );
    }

    // ---- プレビューと check（#120。03 §3・§3.1） ----

    fn preview_options(generation: u32, is_full_refresh: bool) -> PreviewOptions {
        PreviewOptions {
            generation,
            is_full_refresh,
        }
    }

    fn raw_typst(id: &str, src: &str) -> BlockNode {
        BlockNode::RawTypst(tepst_model::RawTypstBlock {
            id: id.into(),
            src: src.into(),
        })
    }

    fn figure(id: &str, asset: &str) -> BlockNode {
        BlockNode::Figure(FigureBlock {
            id: id.into(),
            asset: asset.into(),
            caption: Vec::new(),
            width: None,
            align: FigureAlign::Center,
        })
    }

    fn preview_test_photo(tint: u8) -> Bytes {
        use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
        use std::io::Cursor;

        let image = RgbImage::from_fn(3071, 2051, |x, y| {
            let value = x.wrapping_mul(2_654_435_761) ^ y.wrapping_mul(1_013_904_223);
            let gray = value.to_be_bytes()[0];
            Rgb([gray, gray ^ tint, gray])
        });
        let mut file = Cursor::new(Vec::new());
        DynamicImage::ImageRgb8(image)
            .write_to(&mut file, ImageFormat::Jpeg)
            .unwrap();
        Bytes::new(file.into_inner())
    }

    fn compiled_images(document: &PagedDocument) -> Vec<([f64; 4], typst::visualize::Image)> {
        fn images(
            frame: &Frame,
            offset: Point,
            result: &mut Vec<([f64; 4], typst::visualize::Image)>,
        ) {
            for (position, item) in frame.items() {
                let point = offset + *position;
                match item {
                    FrameItem::Group(group) => images(&group.frame, point, result),
                    FrameItem::Image(image, size, _) => result.push((
                        [
                            point.x.to_pt(),
                            point.y.to_pt(),
                            size.x.to_pt(),
                            size.y.to_pt(),
                        ],
                        image.clone(),
                    )),
                    _ => {}
                }
            }
        }
        let mut result = Vec::new();
        for page in document.pages() {
            images(&page.frame, Point::zero(), &mut result);
        }
        result
    }

    #[test]
    fn preview_downscales_figures_without_changing_layout_or_pdf() {
        use base64::{Engine as _, engine::general_purpose::STANDARD};
        use std::io::Cursor;
        use typst::visualize::ImageKind;

        fn pixel_dimensions(image: &typst::visualize::Image) -> (u32, u32) {
            match image.kind() {
                ImageKind::Raster(raster) => (raster.width(), raster.height()),
                ImageKind::Svg(svg) => {
                    let source = std::str::from_utf8(svg.data().as_slice()).unwrap();
                    let (_, href) = source.split_once(";base64,").unwrap();
                    let (payload, _) = href.split_once('"').unwrap();
                    let bytes = STANDARD.decode(payload).unwrap();
                    image::ImageReader::new(Cursor::new(bytes))
                        .with_guessed_format()
                        .unwrap()
                        .into_dimensions()
                        .unwrap()
                }
                ImageKind::Pdf(_) => panic!("ラスタ画像のはず"),
            }
        }
        let assets = Arc::new(MemoryAssetProvider::new());
        let path = "assets/photo.jpg";
        assets.insert(path, preview_test_photo(0)).unwrap();
        let mut session = Session::new(
            Arc::new(bundled_fonts()),
            assets.clone(),
            Arc::new(MemoryPackageProvider::new()),
        );
        let doc = document(vec![
            figure("f", path),
            BlockNode::Figure(FigureBlock {
                id: "fixed-width".into(),
                asset: path.into(),
                caption: Vec::new(),
                width: Some("50%".into()),
                align: FigureAlign::Right,
            }),
        ]);
        let pdf = session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        let collect = |session: &mut Session, preview| {
            let paged = session.compile(&doc, preview).unwrap().document.unwrap();
            compiled_images(&paged)
        };
        let normal = collect(&mut session, false);
        let resized = collect(&mut session, true);
        assert_eq!(normal.len(), 2);
        assert_eq!(resized.len(), normal.len());
        for ((before, original), (after, preview)) in normal.iter().zip(&resized) {
            let (width, height) = pixel_dimensions(preview);
            assert_eq!(pixel_dimensions(original), (3071, 2051));
            assert_eq!(width.max(height), 1024);
            for (before, after) in before.iter().zip(after) {
                assert!((before - after).abs() < 0.001, "{before} / {after}");
            }
        }
        assert_eq!(
            session.export_pdf(&doc, &PdfOptions::default()).unwrap(),
            pdf
        );

        let options = PreviewOptions {
            generation: 1,
            is_full_refresh: false,
        };
        let preview = session.preview(&doc, &options).unwrap();
        assets.insert(path, preview_test_photo(63)).unwrap();
        let changed = session.preview(&doc, &options).unwrap();
        assert_ne!(preview.pages[0].hash, changed.pages[0].hash);
        assert!(changed.pages[0].svg.is_some());
    }

    #[test]
    fn preview_respects_raw_typst_image_format_and_profile() {
        use typst::visualize::ImageKind;

        let assets = Arc::new(MemoryAssetProvider::new());
        let path = "assets/photo.jpg";
        assets.insert(path, preview_test_photo(0)).unwrap();
        let profile = Bytes::new(b"test profile".as_slice());
        assets.insert("assets/test.icc", profile.clone()).unwrap();
        let mut session = Session::new(
            Arc::new(bundled_fonts()),
            assets,
            Arc::new(MemoryPackageProvider::new()),
        );
        let custom_profile = document(vec![
            raw_typst(
                "profile",
                r#"#set image(format: "jpg", icc: "assets/test.icc")"#,
            ),
            figure("figure", path),
        ]);
        let paged = session
            .compile(&custom_profile, true)
            .unwrap()
            .document
            .unwrap();
        let images = compiled_images(&paged);
        let ImageKind::Raster(original) = images[0].1.kind() else {
            panic!("元のラスタ画像のはず");
        };
        assert_eq!(original.icc(), Some(&profile));
        assert_eq!(original.width(), 3071);

        let wrong_format = document(vec![
            raw_typst("format", r#"#set image(format: "svg")"#),
            figure("figure", path),
        ]);
        let preview = session.compile(&wrong_format, true).unwrap();
        let original = session.compile(&wrong_format, false).unwrap();
        assert!(preview.document.is_none());
        assert!(original.document.is_none());
        assert_eq!(preview.diagnostics, original.diagnostics);
    }

    /// 読まれたパスを記録し、中身は持たないメモリのアセットに任せる。
    #[derive(Default)]
    struct RecordingAssets {
        inner: MemoryAssetProvider,
        reads: Mutex<Vec<String>>,
    }

    impl AssetProvider for RecordingAssets {
        fn read(&self, path: &str) -> Result<Bytes, TepstError> {
            self.reads.lock().unwrap().push(path.to_owned());
            self.inner.read(path)
        }
    }

    #[test]
    fn missing_asset_is_asset_not_found_in_pdf_and_diagnostic_in_check() {
        let doc = document(vec![
            figure("f1", "assets/a.png"),
            figure("f2", "assets/missing.png"),
        ]);
        let mut session = session_with_assets(&[("assets/a.png", PNG)]);
        assert_eq!(
            session.export_pdf(&doc, &PdfOptions::default()),
            Err(TepstError::AssetNotFound {
                path: "assets/missing.png".into()
            })
        );
        // check・preview は、図のブロックを指すコンパイルエラーの診断にする（直前のページを表示し続けるため）
        let check = session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap();
        assert_eq!(check.page_count, None);
        let errors: Vec<_> = check
            .diagnostics
            .iter()
            .filter(|d| d.severity == DiagnosticSeverity::Error)
            .collect();
        assert_eq!(errors.len(), 1, "{:?}", check.diagnostics);
        assert_eq!(errors[0].block_id.as_deref(), Some("f2"));
        // 画像のある図だけなら出力できる。前のコンパイルの「見つからない」を引き継がない
        let doc = document(vec![figure("f1", "assets/a.png")]);
        assert!(session.export_pdf(&doc, &PdfOptions::default()).is_ok());
    }

    #[test]
    fn other_compile_errors_stay_compile_errors() {
        let doc = document(vec![raw_typst("r", "#panic(\"boom\")")]);
        assert!(matches!(
            session().export_pdf(&doc, &PdfOptions::default()),
            Err(TepstError::Compile { .. })
        ));
    }

    #[test]
    fn pdf_permanent_id_follows_document_identity() {
        fn pdf_ids(pdf: &[u8]) -> (&[u8], &[u8]) {
            let marker = b"/ID[(";
            let start = pdf
                .windows(marker.len())
                .rposition(|window| window == marker)
                .unwrap();
            let mut ids = pdf[start + marker.len()..].split(|&byte| byte == b')');
            (
                ids.next().unwrap(),
                ids.next().unwrap().strip_prefix(b"(").unwrap(),
            )
        }

        let mut doc = document(vec![raw_typst("a", "Version one")]);
        doc.meta.doc_id = Some(tepst_model::DocumentId::from_random_bytes([1; 16]));
        let mut session = session();
        let first = session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert_eq!(
            session.export_pdf(&doc, &PdfOptions::default()).unwrap(),
            first
        );

        doc.body = vec![raw_typst("a", "Version two")];
        let edited = session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert_eq!(pdf_ids(&edited).0, pdf_ids(&first).0);
        assert_ne!(pdf_ids(&edited).1, pdf_ids(&first).1);

        doc.meta.doc_id = Some(tepst_model::DocumentId::from_random_bytes([2; 16]));
        let other = session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert_ne!(pdf_ids(&other).0, pdf_ids(&edited).0);
    }

    #[test]
    fn assets_are_read_again_for_each_compile() {
        // メモリのキャッシュ（comemo）があっても、アセットの中身が変われば新しい中身で組む
        let provider = Arc::new(MemoryAssetProvider::new());
        let svg = |fill: &str| {
            Bytes::new(
                format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="{fill}"/></svg>"#)
                    .into_bytes(),
            )
        };
        provider.insert("assets/a.svg", svg("teal")).unwrap();
        let mut session = Session::new(
            Arc::new(bundled_fonts()),
            provider.clone(),
            Arc::new(MemoryPackageProvider::new()),
        );
        let doc = document(vec![figure("f", "assets/a.svg")]);
        let first = session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert_eq!(
            session.export_pdf(&doc, &PdfOptions::default()).unwrap(),
            first
        );
        provider.insert("assets/a.svg", svg("orange")).unwrap();
        assert_ne!(
            session.export_pdf(&doc, &PdfOptions::default()).unwrap(),
            first
        );
    }

    #[test]
    fn only_asset_paths_reach_the_provider_once_per_compile() {
        let provider = Arc::new(RecordingAssets::default());
        provider
            .inner
            .insert("assets/a.png", Bytes::new(PNG.to_vec()))
            .unwrap();
        let mut session = Session::new(
            Arc::new(bundled_fonts()),
            provider.clone(),
            Arc::new(MemoryPackageProvider::new()),
        );
        // 同じ画像を 2 つの図と RawTypst で使っても、1 回のコンパイルでは 1 度だけ読む
        let doc = document(vec![
            figure("f1", "assets/a.png"),
            figure("f2", "assets/a.png"),
            raw_typst("r", r#"#image("/assets/a.png")"#),
        ]);
        session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert_eq!(*provider.reads.lock().unwrap(), ["assets/a.png"]);

        // assets/ の直下の 1 つの名前でないパスは、読まずに「見つからない」にする
        for src in [
            r#"#image("/x.png")"#,
            r#"#image("/assets/sub/a.png")"#,
            r#"#read("/assets")"#,
            r#"#read("/other.txt")"#,
        ] {
            provider.reads.lock().unwrap().clear();
            let doc = document(vec![raw_typst("r", src)]);
            let result = session.export_pdf(&doc, &PdfOptions::default());
            assert!(
                matches!(result, Err(TepstError::Compile { .. })),
                "{src}: {result:?}"
            );
            assert!(provider.reads.lock().unwrap().is_empty(), "{src}");
        }
    }

    #[test]
    fn used_assets_stay_the_same_across_repeated_compiles() {
        // 03 §3: 同じ文書を繰り返し組んでも、読んだ画像の一覧が欠けない（#502 の手順 3）。
        // 2 回目以降は comemo のキャッシュを使いうるが、キャッシュの命中はこのテストでは観測していない。欠けないのは、
        // comemo がキャッシュの検証で `World::file` を呼び直す（記録した呼び出しを、今の World で再び呼んで比べる）
        // ためで、comemo の版を上げるときは、この仕組みが変わっていないかを確かめ直す
        let mut session = session_with_assets(&[
            ("assets/a.png", PNG),
            ("assets/b.svg", SVG.as_bytes()),
            ("assets/unused.png", PNG),
        ]);
        let doc = document(vec![
            figure("f", "assets/a.png"),
            raw_typst("r", r#"#image("/assets/" + "b" + ".svg")"#),
        ]);
        let expected = ["assets/a.png", "assets/b.svg"];
        for _ in 0..3 {
            session.export_pdf(&doc, &PdfOptions::default()).unwrap();
            assert_eq!(session.world.used_assets(), expected);
        }
    }

    /// `check` の結果の `used_assets`。
    fn used_assets(session: &mut Session, doc: &Document) -> Option<Vec<String>> {
        session
            .check(doc, &CheckOptions { generation: 1 })
            .unwrap()
            .used_assets
    }

    fn owned(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|&path| path.to_owned()).collect()
    }

    #[test]
    fn check_returns_assets_read_by_figures_raw_typst_and_built_paths() {
        // 03 §3（#502）: 図・RawTypst の image・文字列を組み立てたパスで読んだ画像が出て、参照しない画像は出ない
        let mut session = session_with_assets(&[
            ("assets/fig.png", PNG),
            ("assets/raw.svg", SVG.as_bytes()),
            ("assets/built-2.png", PNG),
            ("assets/unused.png", PNG),
        ]);
        let doc = document(vec![
            figure("f1", "assets/fig.png"),
            figure("f2", "assets/fig.png"),
            raw_typst("r1", r#"#image("/assets/raw.svg", width: 1em)"#),
            raw_typst(
                "r2",
                r#"#let n = 1 + 1
#image("/assets/built-" + str(n) + ".png")"#,
            ),
            paragraph("p", &["text"]),
        ]);
        let expected = Some(owned(&[
            "assets/built-2.png",
            "assets/fig.png",
            "assets/raw.svg",
        ]));
        assert_eq!(used_assets(&mut session, &doc), expected);
        // 同じ文書の 2 回目（comemo のキャッシュが効く）
        assert_eq!(used_assets(&mut session, &doc), expected);
        // 本文だけを変えた後
        let mut edited = doc.clone();
        edited.body[4] = paragraph("p", &["edited text"]);
        assert_eq!(used_assets(&mut session, &edited), expected);
        // 画像を使うのをやめた後。前の要求の一覧を引き継がない
        edited.body.remove(3);
        edited.body.remove(1);
        edited.body.remove(0);
        assert_eq!(
            used_assets(&mut session, &edited),
            Some(owned(&["assets/raw.svg"]))
        );
        edited.body.remove(0);
        assert_eq!(used_assets(&mut session, &edited), Some(owned(&[])));
        // 元に戻せば、また出る
        assert_eq!(used_assets(&mut session, &doc), expected);
    }

    #[test]
    fn check_has_no_used_assets_when_compile_fails() {
        // 03 §3（#502）: 組版に失敗したら一覧は無い。途中まで読んだ画像を、使用中の全部と誤解させない
        let mut session = session_with_assets(&[("assets/a.png", PNG)]);
        let failing = document(vec![
            figure("f", "assets/a.png"),
            raw_typst("r", "#unknown_function()"),
        ]);
        let check = session
            .check(&failing, &CheckOptions { generation: 1 })
            .unwrap();
        assert_eq!(check.page_count, None);
        assert_eq!(check.used_assets, None);
        // 画像が見つからないときも失敗なので無い
        let missing = document(vec![
            figure("f1", "assets/a.png"),
            figure("f2", "assets/missing.png"),
        ]);
        assert_eq!(used_assets(&mut session, &missing), None);
        // 失敗の後の成功では、失敗した要求の記録を引き継がない
        let ok = document(vec![paragraph("p", &["text"])]);
        assert_eq!(used_assets(&mut session, &ok), Some(owned(&[])));
        assert_eq!(
            used_assets(&mut session, &document(vec![figure("f", "assets/a.png")])),
            Some(owned(&["assets/a.png"]))
        );
        // preview・PDF の出力の後の check も、その check で読んだものだけを返す
        session
            .preview(
                &document(vec![figure("f", "assets/a.png")]),
                &preview_options(1, true),
            )
            .unwrap();
        assert_eq!(used_assets(&mut session, &ok), Some(owned(&[])));
        session
            .export_pdf(
                &document(vec![figure("f", "assets/a.png")]),
                &PdfOptions::default(),
            )
            .unwrap();
        assert_eq!(used_assets(&mut session, &ok), Some(owned(&[])));
    }

    #[test]
    fn check_omits_used_assets_when_math_errors_cause_a_second_compile() {
        // 03 §3（#502）: 数式の実行時エラーで 2 回組んだときは、枠にした式が読むはずの画像が欠けうるので、一覧を省く。
        // 式を直せば、両方の画像が出る
        let provider = Arc::new(RecordingAssets::default());
        for path in ["assets/a.png", "assets/b.png"] {
            provider
                .inner
                .insert(path, Bytes::new(PNG.to_vec()))
                .unwrap();
        }
        let mut session = Session::new(
            Arc::new(bundled_fonts()),
            provider.clone(),
            Arc::new(MemoryPackageProvider::new()),
        );
        let doc = |math: &str| {
            document(vec![
                figure("f", "assets/a.png"),
                math_block("m", math),
                raw_typst("r", r#"#image("/assets/b.png")"#),
            ])
        };
        for _ in 0..2 {
            provider.reads.lock().unwrap().clear();
            let check = session
                .check(&doc("frac(1)"), &CheckOptions { generation: 1 })
                .unwrap();
            assert!(check.page_count.is_some(), "{:?}", check.diagnostics);
            assert!(
                check
                    .diagnostics
                    .iter()
                    .any(|d| d.block_id.as_deref() == Some("m")),
                "{:?}",
                check.diagnostics
            );
            assert_eq!(check.used_assets, None);
            // 2 回組んだことを、プロバイダへの読み出しの回数で確かめる（1 回のコンパイルでは 1 度だけ読む）
            let reads = provider.reads.lock().unwrap();
            assert_eq!(
                reads.iter().filter(|p| *p == "assets/a.png").count(),
                2,
                "{reads:?}"
            );
        }
        assert_eq!(
            used_assets(&mut session, &doc("frac(1, 2)")),
            Some(owned(&["assets/a.png", "assets/b.png"]))
        );
    }

    #[test]
    fn check_omits_used_assets_when_document_dependent_math_is_framed() {
        // 03 §3（#502 のレビュー）: 2 回目のコンパイルでは、文書の定義を使う正しい式も枠になる（03 §2.1）。その式が
        // 文書の定義を通して読む画像（logo.png）は、どちらのコンパイルでも読まれないので、一覧を省く
        let mut session = session_with_assets(&[("assets/logo.png", PNG), ("assets/a.png", PNG)]);
        let doc = |bad: &str| {
            document(vec![
                raw_typst(
                    "r",
                    r#"#let icon(n) = image("/assets/" + n + ".png", height: 1em)"#,
                ),
                math_block("bad", bad),
                math_block("uses", r#"icon("logo")"#),
                figure("f", "assets/a.png"),
            ])
        };
        let check = session
            .check(&doc("frac(1)"), &CheckOptions { generation: 1 })
            .unwrap();
        assert!(check.page_count.is_some(), "{:?}", check.diagnostics);
        assert_eq!(check.used_assets, None);
        // 誤った式を直せば、文書の定義を使う式も組まれ、logo.png が出る
        assert_eq!(
            used_assets(&mut session, &doc("frac(1, 2)")),
            Some(owned(&["assets/a.png", "assets/logo.png"]))
        );
    }

    #[test]
    fn check_omits_used_assets_when_conversion_frames_content() {
        // 03 §3（#502）: 枠にして組まなかった内容（構文の誤った式・閉じていない RawTypst・パスの誤った図・未知のノード・
        // 使えないプラグインのノード）があれば、直した後に読む画像が今は読まれないので、一覧を省く。
        // 中身を組む警告（図の幅の誤り・フォントが無い）では省かない
        let mut session = session_with_assets(&[("assets/logo.png", PNG), ("assets/a.png", PNG)]);
        let with = |block: BlockNode| {
            document(vec![
                raw_typst(
                    "r",
                    r#"#let icon(n) = image("/assets/" + n + ".png", height: 1em)"#,
                ),
                block,
                figure("f", "assets/a.png"),
            ])
        };
        for (name, block) in [
            ("構文の誤った式", math_block("m", r#"icon("logo""#)),
            (
                "閉じていない RawTypst",
                raw_typst("open", r#"#image("/assets/logo.png"#),
            ),
            ("パスの誤った図", figure("bad", "logo.png")),
            (
                "未知のノード",
                BlockNode::Unknown(serde_json::json!({
                    "type": "futureBlock",
                    "id": "u",
                    "src": "#image(\"/assets/logo.png\")"
                })),
            ),
            (
                "使えないプラグインのノード",
                BlockNode::PluginBlock(tepst_model::PluginBlockNode {
                    id: "plugin".into(),
                    plugin: "missing-plugin".into(),
                    node: "box".into(),
                    attrs: serde_json::Map::new(),
                    children: vec![raw_typst("inner", r#"#image("/assets/logo.png")"#)],
                }),
            ),
        ] {
            let check = session
                .check(&with(block), &CheckOptions { generation: 1 })
                .unwrap();
            assert!(
                check.page_count.is_some(),
                "{name}: {:?}",
                check.diagnostics
            );
            assert!(!check.diagnostics.is_empty(), "{name}");
            assert_eq!(check.used_assets, None, "{name}");
        }
        let wide = BlockNode::Figure(FigureBlock {
            id: "wide".into(),
            asset: "assets/logo.png".into(),
            caption: Vec::new(),
            width: Some("wide".into()),
            align: FigureAlign::Center,
        });
        let check = session
            .check(&with(wide), &CheckOptions { generation: 1 })
            .unwrap();
        assert_eq!(check.diagnostics.len(), 1, "{:?}", check.diagnostics);
        assert_eq!(
            check.used_assets,
            Some(owned(&["assets/a.png", "assets/logo.png"]))
        );
        let mut missing_font = with(paragraph("p", &["text"]));
        missing_font.settings.text.font = vec!["No Such Font".into()];
        let check = session
            .check(&missing_font, &CheckOptions { generation: 1 })
            .unwrap();
        assert_eq!(check.diagnostics.len(), 1, "{:?}", check.diagnostics);
        assert_eq!(check.used_assets, Some(owned(&["assets/a.png"])));
    }

    /// 改ページで区切った、ページごとに 1 段落の文書。
    fn pages_document(texts: &[&str]) -> Document {
        let mut body = Vec::new();
        for (index, text) in texts.iter().enumerate() {
            if index > 0 {
                body.push(BlockNode::PageBreak {
                    id: format!("b{index}"),
                });
            }
            body.push(paragraph(&format!("p{index}"), &[text]));
        }
        document(body)
    }

    /// SVG を返したページの番号。
    fn pages_with_svg(result: &PreviewResult) -> Vec<u32> {
        result
            .pages
            .iter()
            .filter(|page| page.svg.is_some())
            .map(|page| page.index)
            .collect()
    }

    #[test]
    fn preview_returns_svg_only_for_changed_pages() {
        let mut session = session();
        let first = session
            .preview(
                &pages_document(&["one", "two", "three"]),
                &preview_options(1, false),
            )
            .unwrap();
        assert_eq!(first.generation, 1);
        assert_eq!(first.diagnostics, vec![]);
        // 初回は前回のハッシュが無いので、全ページを返す
        assert_eq!(pages_with_svg(&first), [0, 1, 2]);
        let svg = first.pages[0].svg.as_deref().unwrap();
        assert!(svg.starts_with("<svg"), "{svg}");
        assert!(first.pages.iter().all(|page| page.hash.len() == 32));

        // 同じ文書なら、どのページも前回と同じ
        let same = session
            .preview(
                &pages_document(&["one", "two", "three"]),
                &preview_options(2, false),
            )
            .unwrap();
        assert_eq!(same.generation, 2);
        assert_eq!(pages_with_svg(&same), Vec::<u32>::new());
        let hashes = |result: &PreviewResult| -> Vec<String> {
            result.pages.iter().map(|page| page.hash.clone()).collect()
        };
        assert_eq!(hashes(&same), hashes(&first));

        // 2 ページ目だけを変えると、2 ページ目だけを返す
        let changed = session
            .preview(
                &pages_document(&["one", "TWO", "three"]),
                &preview_options(3, false),
            )
            .unwrap();
        assert_eq!(pages_with_svg(&changed), [1]);
        assert_ne!(changed.pages[1].hash, first.pages[1].hash);

        // isFullRefresh なら、変わっていないページも返す
        let full = session
            .preview(
                &pages_document(&["one", "TWO", "three"]),
                &preview_options(4, true),
            )
            .unwrap();
        assert_eq!(pages_with_svg(&full), [0, 1, 2]);
        assert_eq!(hashes(&full), hashes(&changed));

        // ページが増えたら、増えたページを返す
        let longer = session
            .preview(
                &pages_document(&["one", "TWO", "three", "four"]),
                &preview_options(5, false),
            )
            .unwrap();
        assert_eq!(pages_with_svg(&longer), [3]);
    }

    #[test]
    fn preview_compile_error_goes_to_diagnostics_and_keeps_hashes() {
        let mut session = session();
        let doc = pages_document(&["one", "two"]);
        session.preview(&doc, &preview_options(1, false)).unwrap();

        let mut broken = pages_document(&["one", "two"]);
        broken.body.push(raw_typst("r", "#unknown_function()"));
        let failed = session
            .preview(&broken, &preview_options(2, false))
            .unwrap();
        assert_eq!(failed.generation, 2);
        assert_eq!(failed.pages, vec![]);
        assert!(
            failed
                .diagnostics
                .iter()
                .any(|d| d.severity == DiagnosticSeverity::Error && d.range.is_some()),
            "{:?}",
            failed.diagnostics
        );

        // 失敗したプレビューはハッシュを変えないので、前に成功した文書と比べる
        let again = session.preview(&doc, &preview_options(3, false)).unwrap();
        assert_eq!(pages_with_svg(&again), Vec::<u32>::new());
    }

    #[test]
    fn check_returns_page_count_without_touching_hashes() {
        let mut session = session();
        let doc = pages_document(&["one", "two"]);
        session.preview(&doc, &preview_options(1, false)).unwrap();

        // 2 ページ目を変えた文書を check・PDF の出力に渡す
        let edited = pages_document(&["one", "TWO", "three"]);
        let checked = session
            .check(&edited, &CheckOptions { generation: 7 })
            .unwrap();
        assert_eq!(checked.generation, 7);
        assert_eq!(checked.page_count, Some(3));
        assert_eq!(checked.diagnostics, vec![]);
        session.export_pdf(&edited, &PdfOptions::default()).unwrap();

        // check・PDF の出力がハッシュを変えていれば、ここでは何も返らない。前のプレビューと比べるので、
        // 変えた 2 ページ目と増えた 3 ページ目を返す（ハッシュはソースの位置も含むので、1 ページ目も返ることがある）
        let again = session
            .preview(&edited, &preview_options(2, false))
            .unwrap();
        let changed = pages_with_svg(&again);
        assert!(changed.ends_with(&[1, 2]), "{changed:?}");

        // コンパイルに失敗したら、ページ数は無く、エラーが診断に入る
        let failed = session
            .check(
                &document(vec![raw_typst("r", "#unknown_function()")]),
                &CheckOptions { generation: 8 },
            )
            .unwrap();
        assert_eq!(failed.page_count, None);
        assert!(
            failed
                .diagnostics
                .iter()
                .any(|d| d.severity == DiagnosticSeverity::Error)
        );
    }

    #[test]
    fn invalid_inline_math_warnings_carry_index_and_utf16_range() {
        // 段落に誤った式が 2 つあっても、数式の `id` でどちらの式か区別でき、範囲は式の `src` の中の UTF-16 の位置に
        // なる（03 §2.2・§2.3。#237・#349）
        let math_inline = |id: &str, src: &str| InlineNode::Math {
            id: id.into(),
            display: false,
            syntax: MathSyntax::Typst,
            src: src.to_owned(),
        };
        let text = |text: &str| InlineNode::Text {
            text: text.to_owned(),
            marks: vec![],
        };
        let doc = document(vec![
            paragraph_of(
                "p",
                vec![
                    math_inline("ok", "x"),
                    text(" 😀 "),
                    // 前後の空白と、サロゲートペアの後ろの、最初の式を閉じる `$`（UTF-8 では 6..7）
                    math_inline("bad-1", " 😀 a$ b $c"),
                    InlineNode::Footnote {
                        content: vec![math_inline("bad-2", "std.eval(\"1\")")],
                    },
                    // LaTeX の式の誤りは範囲を持たない（03 §2.7）
                    InlineNode::Math {
                        id: "math-latex".into(),
                        display: false,
                        syntax: MathSyntax::Latex,
                        src: r"\newcommand{\a}{b}".to_owned(),
                    },
                ],
            ),
            math_block("m", "😀 #x"),
        ]);
        let mut session = session();
        let preview = session
            .preview(&doc, &preview_options(1, true))
            .unwrap()
            .diagnostics;
        let check = session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap()
            .diagnostics;
        for diagnostics in [preview, check] {
            let located: Vec<_> = diagnostics
                .iter()
                .map(|d| {
                    (
                        d.severity,
                        d.block_id.as_deref(),
                        d.math_id.as_deref(),
                        d.range.clone(),
                    )
                })
                .collect();
            assert_eq!(
                located,
                [
                    (
                        DiagnosticSeverity::Warning,
                        Some("p"),
                        Some("bad-1"),
                        Some(5..6)
                    ),
                    (
                        DiagnosticSeverity::Warning,
                        Some("p"),
                        Some("bad-2"),
                        Some(0..3)
                    ),
                    (
                        DiagnosticSeverity::Warning,
                        Some("p"),
                        Some("math-latex"),
                        None
                    ),
                    (
                        DiagnosticSeverity::Warning,
                        Some("m"),
                        Some("m-math"),
                        Some(3..4)
                    ),
                ],
                "{diagnostics:?}"
            );
        }
    }

    #[test]
    fn convert_and_compile_warnings_reach_diagnostics() {
        let doc = document(vec![
            // 変換の警告（誤った数式。枠になり、組版は続く）
            math_block("m", "a$b"),
            // コンパイルの警告（無いフォント）
            raw_typst("r", "#set text(font: \"Tepst No Such Font\")"),
            paragraph("p", &["text"]),
        ]);
        let mut session = session();
        for diagnostics in [
            session
                .preview(&doc, &preview_options(1, false))
                .unwrap()
                .diagnostics,
            session
                .check(&doc, &CheckOptions { generation: 1 })
                .unwrap()
                .diagnostics,
        ] {
            assert!(
                diagnostics
                    .iter()
                    .all(|d| d.severity == DiagnosticSeverity::Warning),
                "{diagnostics:?}"
            );
            // 変換の警告が先に、元のブロックの ID と、式の `src` の中の位置を持って入る。閉じの `$` を壊した構文の
            // 誤りなので、本体の末尾の幅の無い範囲になる（03 §2.7）。別行数式も数式の `id` を持つ
            assert_eq!(diagnostics.len(), 2, "{diagnostics:?}");
            assert_eq!(diagnostics[0].block_id.as_deref(), Some("m"));
            assert_eq!(diagnostics[0].math_id.as_deref(), Some("m-math"));
            assert_eq!(diagnostics[0].range, Some(3..3));
            assert_eq!(diagnostics[1].math_id, None);
            // コンパイルの警告は、RawTypst の `src` の中の位置（`"Tepst No Such Font"`）を指す
            assert!(diagnostics[1].message.contains("unknown font family"));
            assert_eq!(diagnostics[1].block_id.as_deref(), Some("r"));
            assert_eq!(diagnostics[1].range, Some(16..36));
        }
        // 警告があってもページは返る
        let result = session.preview(&doc, &preview_options(2, true)).unwrap();
        assert_eq!(result.pages.len(), 1);
    }

    #[test]
    fn invalid_document_is_still_error() {
        // 空の URL のリンクは変換で InvalidDocument になる（03 §2.5）
        let doc = document(vec![paragraph_of(
            "p",
            vec![InlineNode::Link {
                url: String::new(),
                children: vec![],
            }],
        )]);
        let mut session = session();
        assert!(matches!(
            session.preview(&doc, &preview_options(1, false)),
            Err(TepstError::InvalidDocument { .. })
        ));
        assert!(matches!(
            session.check(&doc, &CheckOptions { generation: 1 }),
            Err(TepstError::InvalidDocument { .. })
        ));
    }

    /// 呼ぶたびに 2.4 ミリ秒進む時計。
    struct StepClock(std::sync::Mutex<f64>);

    impl Clock for StepClock {
        fn now_ms(&self) -> f64 {
            let mut now = self.0.lock().unwrap();
            *now += 2.4;
            *now
        }
    }

    #[test]
    fn elapsed_ms_uses_injected_clock() {
        let doc = pages_document(&["one"]);
        let mut session = session();
        // 時計が無ければ 0
        assert_eq!(
            session
                .preview(&doc, &preview_options(1, false))
                .unwrap()
                .elapsed_ms,
            0
        );
        session.set_clock(Arc::new(StepClock(std::sync::Mutex::new(0.0))));
        assert_eq!(
            session
                .preview(&doc, &preview_options(2, false))
                .unwrap()
                .elapsed_ms,
            2
        );
        assert_eq!(
            session
                .check(&doc, &CheckOptions { generation: 3 })
                .unwrap()
                .elapsed_ms,
            2
        );
    }

    #[test]
    fn evict_max_age_can_be_changed() {
        let mut cached = session();
        let mut uncached = session();
        // 既定値と、設定した値がセッションに残ること（evict はこの値で呼ぶ）
        assert_eq!(cached.evict_max_age(), DEFAULT_EVICT_MAX_AGE);
        assert_eq!(DEFAULT_EVICT_MAX_AGE, 10);
        uncached.set_evict_max_age(0);
        assert_eq!(uncached.evict_max_age(), 0);
        assert_eq!(cached.evict_max_age(), DEFAULT_EVICT_MAX_AGE);
        uncached.set_evict_max_age(3);
        assert_eq!(uncached.evict_max_age(), 3);
        uncached.set_evict_max_age(0);

        // 0 はコンパイルのたびにキャッシュをすべて捨てるが、結果は変わらない。設定した後もコンパイルが動き、
        // 値が変わらないこと
        let doc = pages_document(&["one", "two"]);
        for _ in 0..2 {
            let a = cached.preview(&doc, &preview_options(1, true)).unwrap();
            let b = uncached.preview(&doc, &preview_options(1, true)).unwrap();
            assert_eq!(a.pages, b.pages);
        }
        assert_eq!(uncached.evict_max_age(), 0);
        assert_eq!(cached.evict_max_age(), DEFAULT_EVICT_MAX_AGE);
    }

    #[test]
    fn preview_handles_fewer_pages() {
        let mut session = session();
        let four = session
            .preview(
                &pages_document(&["one", "two", "three", "four"]),
                &preview_options(1, false),
            )
            .unwrap();
        assert_eq!(four.pages.len(), 4);
        assert_eq!(session.page_hashes.len(), 4);

        // 最後のページを消すと、残る 3 ページは前回と同じなので SVG を返さず、ハッシュの列も 3 つになる
        let three = session
            .preview(
                &pages_document(&["one", "two", "three"]),
                &preview_options(2, false),
            )
            .unwrap();
        assert_eq!(three.pages.len(), 3);
        assert_eq!(pages_with_svg(&three), Vec::<u32>::new());
        assert_eq!(
            three
                .pages
                .iter()
                .map(|page| page.index)
                .collect::<Vec<_>>(),
            [0, 1, 2]
        );
        assert_eq!(session.page_hashes.len(), 3);
        assert_eq!(
            three
                .pages
                .iter()
                .map(|page| page.hash.clone())
                .collect::<Vec<_>>(),
            four.pages[..3]
                .iter()
                .map(|page| page.hash.clone())
                .collect::<Vec<_>>()
        );

        // 消したページを戻すと、4 ページ目は前回（3 ページ）に無いので SVG を返す
        let again = session
            .preview(
                &pages_document(&["one", "two", "three", "four"]),
                &preview_options(3, false),
            )
            .unwrap();
        assert!(pages_with_svg(&again).ends_with(&[3]));
        assert_eq!(session.page_hashes.len(), 4);
    }

    #[test]
    fn world_clears_cached_assets_after_compile() {
        let doc = document(vec![BlockNode::Figure(FigureBlock {
            id: "f1".into(),
            asset: "assets/sample.png".into(),
            caption: Vec::new(),
            width: None,
            align: FigureAlign::Center,
        })]);
        let mut session = session_with_assets(&[("assets/sample.png", PNG)]);
        let preview = session.preview(&doc, &preview_options(1, true)).unwrap();
        assert_eq!(preview.diagnostics, Vec::new());
        assert_eq!(session.world.cached_file_count(), 0);

        let check = session
            .check(&doc, &CheckOptions { generation: 2 })
            .unwrap();
        assert_eq!(check.diagnostics, Vec::new());
        assert_eq!(session.world.cached_file_count(), 0);

        let pdf = session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert!(pdf.starts_with(b"%PDF-"));
        assert_eq!(session.world.cached_file_count(), 0);

        // 欠落したアセットがあるときも files は空になり、missing は export_pdf のエラーに使われる
        let mut missing_session = session_with_assets(&[]);
        let err = missing_session
            .export_pdf(&doc, &PdfOptions::default())
            .unwrap_err();
        assert_eq!(
            err,
            TepstError::AssetNotFound {
                path: "assets/sample.png".into()
            }
        );
        assert_eq!(missing_session.world.cached_file_count(), 0);
    }

    fn collect_text_x(frame: &Frame, offset: Point, out: &mut Vec<(f64, String)>) {
        for (pos, item) in frame.items() {
            let abs = Point::new(offset.x + pos.x, offset.y + pos.y);
            match item {
                FrameItem::Group(group) => collect_text_x(&group.frame, abs, out),
                FrameItem::Text(text) => out.push((abs.x.to_pt(), text.text.to_string())),
                FrameItem::Shape(..)
                | FrameItem::Image(..)
                | FrameItem::Link(..)
                | FrameItem::Tag(..) => {}
            }
        }
    }

    fn package_files(entries: &[(&str, &[u8])]) -> crate::PackageFiles {
        crate::PackageFiles::from_files(
            entries
                .iter()
                .map(|(path, data)| ((*path).to_owned(), Bytes::new((*data).to_vec()))),
        )
    }

    #[test]
    fn resolves_preview_package_and_transitive_dependencies_via_raw_typst() {
        let packages = Arc::new(MemoryPackageProvider::new());
        packages.insert(
            "@preview/child:0.2.0".parse().unwrap(),
            package_files(&[
                (
                    "typst.toml",
                    br#"[package]
name = "child"
version = "0.2.0"
entrypoint = "lib.typ"
"#,
                ),
                ("lib.typ", br#"#let prefix = "hello""#),
            ]),
        );
        packages.insert(
            "@preview/parent:0.1.0".parse().unwrap(),
            package_files(&[
                (
                    "typst.toml",
                    br#"[package]
name = "parent"
version = "0.1.0"
entrypoint = "src/lib.typ"
"#,
                ),
                (
                    "src/lib.typ",
                    br#"#import "@preview/child:0.2.0": prefix
#import "sub.typ": suffix
#let message() = [#(prefix)-#(suffix)-#read("../data.txt")]
"#,
                ),
                ("src/sub.typ", br#"#let suffix = "world""#),
                ("data.txt", b"ok"),
            ]),
        );
        let mut session = Session::new(
            Arc::new(bundled_fonts()),
            Arc::new(MemoryAssetProvider::new()),
            packages,
        );
        let doc = document(vec![raw_typst(
            "r",
            r#"#import "@preview/parent:0.1.0": message
#message()"#,
        )]);
        let check = session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap();
        assert_eq!(check.diagnostics, Vec::new());
        assert_eq!(check.page_count, Some(1));
        let pdf = session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert!(pdf.starts_with(b"%PDF-"));

        let mut text = String::new();
        let paged = session.compile(&doc, false).unwrap().document.unwrap();
        extract_frame_text(&paged.pages()[0].frame, &mut text);
        assert!(text.contains("hello-world-ok"), "{text}");
    }

    #[test]
    fn package_failure_produces_diagnostic_and_recovers_and_calls_provider_once_per_compile() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

        struct ToggleProvider {
            available: AtomicBool,
            calls: AtomicUsize,
        }

        impl PackageProvider for ToggleProvider {
            fn resolve(
                &self,
                spec: &crate::PackageSpec,
            ) -> Result<crate::PackageFiles, TepstError> {
                self.calls.fetch_add(1, Ordering::SeqCst);
                if self.available.load(Ordering::SeqCst) {
                    Ok(package_files(&[
                        (
                            "typst.toml",
                            br#"[package]
name = "pkg"
version = "0.1.0"
entrypoint = "lib.typ"
"#,
                        ),
                        ("lib.typ", br#"#let ok = "ready""#),
                    ]))
                } else {
                    Err(TepstError::Package {
                        spec: spec.to_string(),
                        message: "オフラインです".to_owned(),
                    })
                }
            }
        }

        let provider = Arc::new(ToggleProvider {
            available: AtomicBool::new(false),
            calls: AtomicUsize::new(0),
        });
        let mut session = Session::new(
            Arc::new(bundled_fonts()),
            Arc::new(MemoryAssetProvider::new()),
            provider.clone(),
        );
        // 実行時に失敗する数式を含め、2 パス目のコンパイルが走ってもプロバイダは 1 要求で 1 回しか呼ばれない
        let doc_with_math = document(vec![
            math_block("m", "alp"),
            raw_typst("r", r#"#import "@preview/pkg:0.1.0": ok"#),
        ]);
        let check = session
            .check(&doc_with_math, &CheckOptions { generation: 1 })
            .unwrap();
        assert_eq!(check.page_count, None);
        assert_eq!(provider.calls.load(Ordering::SeqCst), 1);
        assert!(
            check
                .diagnostics
                .iter()
                .any(|d| d.severity == DiagnosticSeverity::Error
                    && d.block_id.as_deref() == Some("r")
                    && d.range.is_some()),
            "{:?}",
            check.diagnostics
        );

        let doc = document(vec![raw_typst(
            "r",
            r#"#import "@preview/pkg:0.1.0": ok
#ok"#,
        )]);
        let err = session
            .export_pdf(&doc, &PdfOptions::default())
            .unwrap_err();
        assert_eq!(
            err,
            TepstError::Package {
                spec: "@preview/pkg:0.1.0".to_owned(),
                message: "オフラインです".to_owned(),
            }
        );

        // 次の要求でプロバイダが復旧すると、失敗を引きずらず成功する
        provider.available.store(true, Ordering::SeqCst);
        let pdf = session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert!(pdf.starts_with(b"%PDF-"));
    }

    #[test]
    fn invalid_utf8_package_source_is_diagnostic() {
        let packages = Arc::new(MemoryPackageProvider::new());
        packages.insert(
            "@preview/broken:0.1.0".parse().unwrap(),
            package_files(&[
                (
                    "typst.toml",
                    br#"[package]
name = "broken"
version = "0.1.0"
entrypoint = "lib.typ"
"#,
                ),
                ("lib.typ", b"\xff\xfe"),
            ]),
        );
        let mut session = Session::new(
            Arc::new(bundled_fonts()),
            Arc::new(MemoryAssetProvider::new()),
            packages,
        );
        let doc = document(vec![raw_typst(
            "r",
            r#"#import "@preview/broken:0.1.0": *"#,
        )]);
        let check = session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap();
        assert_eq!(check.page_count, None);
        assert!(
            check
                .diagnostics
                .iter()
                .any(|d| d.severity == DiagnosticSeverity::Error
                    && d.block_id.as_deref() == Some("r")),
            "{:?}",
            check.diagnostics
        );
    }
}
