// 初版: Antigravity / Gemini 4 Neon / 2026-12-04 (#532)

//! 画像が多い作業ディレクトリでのアセット名完全一致検査の性能計測（03 §6.6）。
//!
//! 通常のテストでは実行しない。リリースビルドで手動実行する:
//! ```text
//! cargo test --release -p tepst-native --test asset_exact_name_perf -- --ignored --nocapture --test-threads=1
//! ```

use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tepst_model::{
    BlockNode, CheckOptions, Document, DocumentMeta, FigureAlign, FigureBlock, InlineNode,
    ParagraphBlock, TepstError,
};
use tepst_native::{WorkDirAssets, load_fonts};
use tepst_render::{AssetProvider, Bytes, MemoryPackageProvider, Session, is_asset_path};

const TINY_PNG: &[u8] = include_bytes!("images/tiny.png");
const COUNTS: &[usize] = &[100, 300, 500];
const ITERATIONS: usize = 5;

#[derive(Clone, Copy)]
enum FallbackMode {
    ReadDir,
    None,
}

struct BenchAssets {
    asset_dir: PathBuf,
    mode: FallbackMode,
}

impl BenchAssets {
    fn read_bytes(&self, path: &str) -> Result<Vec<u8>, TepstError> {
        let not_found = || TepstError::AssetNotFound {
            path: path.to_owned(),
        };
        let Some(name) = path.strip_prefix("assets/").filter(|_| is_asset_path(path)) else {
            return Err(not_found());
        };
        let file = self.asset_dir.join(name);
        let io_error = |error| TepstError::Io {
            message: format!("画像 {path} を読めません: {error}"),
        };
        match fs::symlink_metadata(&file) {
            Ok(metadata) if metadata.is_file() => {}
            Ok(_) => return Err(not_found()),
            Err(error) if error.kind() == ErrorKind::NotFound => return Err(not_found()),
            Err(error) => return Err(io_error(error)),
        }
        if matches!(self.mode, FallbackMode::ReadDir) {
            match has_exact_name_read_dir(&self.asset_dir, name) {
                Ok(true) => {}
                Ok(false) => return Err(not_found()),
                Err(error) if error.kind() == ErrorKind::NotFound => return Err(not_found()),
                Err(error) => return Err(io_error(error)),
            }
        }
        let mut handle = match File::open(&file) {
            Ok(handle) => handle,
            Err(error) if error.kind() == ErrorKind::NotFound => return Err(not_found()),
            Err(error) => return Err(io_error(error)),
        };
        match handle.metadata() {
            Ok(metadata) if metadata.is_file() => {}
            Ok(_) => return Err(not_found()),
            Err(error) => return Err(io_error(error)),
        }
        let mut data = Vec::new();
        match handle.read_to_end(&mut data) {
            Ok(_) => Ok(data),
            Err(error) if error.kind() == ErrorKind::NotFound => Err(not_found()),
            Err(error) => Err(io_error(error)),
        }
    }
}

impl AssetProvider for BenchAssets {
    fn read(&self, path: &str) -> Result<Bytes, TepstError> {
        self.read_bytes(path).map(Bytes::new)
    }
}

fn has_exact_name_read_dir(asset_dir: &Path, name: &str) -> std::io::Result<bool> {
    for entry in fs::read_dir(asset_dir)? {
        if entry?.file_name() == name {
            return Ok(true);
        }
    }
    Ok(false)
}

fn asset_name(index: usize) -> String {
    format!("{index:064x}.png")
}

fn build_document(count: usize, revision: usize) -> Document {
    let mut body = Vec::with_capacity(count + 1);
    body.push(BlockNode::Paragraph(ParagraphBlock {
        id: "p0".to_owned(),
        align: None,
        children: vec![InlineNode::Text {
            text: format!("body-{revision}"),
            marks: vec![],
        }],
    }));
    for i in 0..count {
        body.push(BlockNode::Figure(FigureBlock {
            id: format!("f{i}"),
            asset: format!("assets/{}", asset_name(i)),
            width: None,
            align: FigureAlign::Center,
            caption: vec![],
        }));
    }
    Document::new(
        DocumentMeta::new("2026-12-04T00:00:00Z", "tepst/1.0.0"),
        body,
    )
}

fn summarize(samples: &[Duration]) -> (f64, f64, f64) {
    let mut sorted = samples.to_vec();
    sorted.sort();
    let ms = |d: Duration| d.as_secs_f64() * 1000.0;
    (
        ms(sorted[sorted.len() / 2]),
        ms(sorted[0]),
        ms(sorted[sorted.len() - 1]),
    )
}

#[test]
#[ignore = "画像が多い作業ディレクトリでのアセット名一致検査の時間を手動で計測する"]
#[expect(clippy::print_stderr, reason = "手動の性能計測の結果を記録する")]
fn measure_exact_asset_name_check() {
    let fonts_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/fonts");
    let fonts = Arc::new(load_fonts(&fonts_dir).unwrap());
    let work_root =
        std::env::temp_dir().join(format!("tepst-native-asset-perf-{}", std::process::id()));
    let _ = fs::remove_dir_all(&work_root);
    fs::create_dir_all(&work_root).unwrap();

    for &count in COUNTS {
        let asset_dir = work_root.join(format!("assets-{count}"));
        fs::create_dir_all(&asset_dir).unwrap();
        for i in 0..count {
            fs::write(asset_dir.join(asset_name(i)), TINY_PNG).unwrap();
        }
        let doc = build_document(count, 0);
        let paths: Vec<String> = (0..count)
            .map(|i| format!("assets/{}", asset_name(i)))
            .collect();

        let cases: [(&str, Arc<dyn AssetProvider>); 3] = [
            (
                "read_dir",
                Arc::new(BenchAssets {
                    asset_dir: asset_dir.clone(),
                    mode: FallbackMode::ReadDir,
                }),
            ),
            (
                "none",
                Arc::new(BenchAssets {
                    asset_dir: asset_dir.clone(),
                    mode: FallbackMode::None,
                }),
            ),
            ("canonicalize", Arc::new(WorkDirAssets::new(asset_dir))),
        ];

        for (label, provider) in cases {
            let mut session = Session::new(
                fonts.clone(),
                provider.clone(),
                Arc::new(MemoryPackageProvider::new()),
            );

            let start = Instant::now();
            let cold_res = session
                .check(&doc, &CheckOptions { generation: 1 })
                .unwrap();
            let cold = start.elapsed();
            assert!(cold_res.page_count.is_some());
            assert_eq!(cold_res.used_assets.as_ref().map(Vec::len), Some(count));

            let mut warm_samples = Vec::with_capacity(ITERATIONS);
            for gen_idx in 0..ITERATIONS {
                let generation = u32::try_from(gen_idx + 2).unwrap();
                let start = Instant::now();
                let res = session.check(&doc, &CheckOptions { generation }).unwrap();
                warm_samples.push(start.elapsed());
                assert_eq!(res.used_assets.as_ref().map(Vec::len), Some(count));
            }

            let mut edit_samples = Vec::with_capacity(ITERATIONS);
            for rev in 1..=ITERATIONS {
                let edited = build_document(count, rev);
                let generation = u32::try_from(rev + 10).unwrap();
                let start = Instant::now();
                let res = session
                    .check(&edited, &CheckOptions { generation })
                    .unwrap();
                edit_samples.push(start.elapsed());
                assert_eq!(res.used_assets.as_ref().map(Vec::len), Some(count));
            }

            let mut read_samples = Vec::with_capacity(ITERATIONS);
            for _ in 0..ITERATIONS {
                let start = Instant::now();
                for path in &paths {
                    let bytes = provider.read(path).unwrap();
                    assert_eq!(bytes.len(), TINY_PNG.len());
                }
                read_samples.push(start.elapsed());
            }

            let (warm_med, warm_min, warm_max) = summarize(&warm_samples);
            let (edit_med, edit_min, edit_max) = summarize(&edit_samples);
            let (read_med, read_min, read_max) = summarize(&read_samples);
            eprintln!(
                "count={count:>3}, mode={label:<12}, cold={:.2}ms, warm={:.2}ms ({:.2}..{:.2}), edit={:.2}ms ({:.2}..{:.2}), read_all={:.2}ms ({:.2}..{:.2})",
                cold.as_secs_f64() * 1000.0,
                warm_med,
                warm_min,
                warm_max,
                edit_med,
                edit_min,
                edit_max,
                read_med,
                read_min,
                read_max
            );
        }
    }

    let _ = fs::remove_dir_all(&work_root);
}
