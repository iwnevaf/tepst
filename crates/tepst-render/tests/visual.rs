// 初版: Claude Code / Opus 5.5 / 2026-12-08 (#146)

//! 見た目の回帰テスト（08 §2.5）。
//!
//! 契約テスト（`contract.rs`）の期待値の PDF（`fixtures/expected/<名前>.pdf`）をページごとに PNG にし、本文の数式の
//! 期待値（`fixtures/expected/math/<名前>.json` の `svg`）を PNG にして、基準の画像（`fixtures/visual/`）と画素で比べる。
//! 契約テストはエンジンの出力が期待値とバイト列で同じことを確かめ、このテストは期待値の見た目が基準と同じことを
//! 確かめる。期待値を書き換えたとき（Typst の版を上げたときなど）に、見た目が変わったかどうかが分かる。
//!
//! PDF は hayro、SVG は resvg で画素にする。どちらも Typst の依存として既に入っているもので、PDF に埋め込んだ
//! フォントと、SVG の中の字形の輪郭だけを使うので、OS のフォントには左右されない。
//!
//! 時間がかかるので、通常のテストでは実行しない（`--ignored` を付けたときだけ）。手で実行する:
//!
//! ```text
//! pnpm test:visual          # 比べる（cargo test -p tepst-render --test visual -- --ignored match_baseline）
//! pnpm test:visual:update   # 基準を書き出す（cargo test -p tepst-render --test visual -- --ignored update_baseline）
//! ```
//!
//! 違いがあると、実際の画像（`*.actual.png`）と、違う画素を赤で示した画像（`*.diff.png`）を
//! `target/visual-regression/` に書き出して失敗する。

use std::path::{Path, PathBuf};

use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ImageEncoder, Rgb, RgbImage};
use resvg::{tiny_skia, usvg};

/// PDF を画素にする倍率（1 pt を 1.5 px。108 dpi）。小さな字形の違いも数十の画素になり、基準のファイルは小さく保てる。
const PDF_SCALE: f32 = 1.5;

/// 数式の SVG を画素にする倍率（usvg は 1 pt を 4/3 px と読むので、1 pt を 4 px。288 dpi）。式は小さいので、PDF より大きくする。
const MATH_SCALE: f32 = 3.0;

/// 画素が「違う」とみなす、色の成分の差の下限（0〜255）。これ以下の差は、アンチエイリアスの丸めの違い
/// （CPU の SIMD の違いなど）として無視する。
const CHANNEL_TOLERANCE: u8 = 32;

/// 1 枚の画像で許す、違う画素の数。字形 1 つの違いでも数十の画素が変わるので、これを超えたら見た目の違いとする。
const MAX_DIFFERENT_PIXELS: usize = 4;

fn workspace_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn fixtures_dir() -> PathBuf {
    workspace_dir().join("fixtures")
}

/// 基準の画像の置き場。PDF は `pdf/<名前>-<ページ>.png`、数式は `math/<名前>.png`。
fn baseline_dir() -> PathBuf {
    fixtures_dir().join("visual")
}

/// 違いがあったときに、実際の画像と差分の画像を書き出す場所。
fn output_dir() -> PathBuf {
    workspace_dir().join("target/visual-regression")
}

/// `dir` の中の、拡張子が `extension` のファイルの名前（拡張子を除く）を名前順に返す。
fn stems(dir: &Path, extension: &str) -> Vec<String> {
    let entries = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("{}: {e}", dir.display()));
    let mut names: Vec<String> = entries
        .map(|entry| entry.unwrap_or_else(|e| panic!("{e}")).path())
        .filter(|path| path.extension().is_some_and(|ext| ext == extension))
        .filter_map(|path| Some(path.file_stem()?.to_string_lossy().into_owned()))
        .collect();
    names.sort();
    names
}

/// 比べる画像の一覧。`(基準からの相対パス, 画像)` を返す。
fn render_all() -> Vec<(String, RgbImage)> {
    let mut images = Vec::new();

    let expected = fixtures_dir().join("expected");
    let pdf_names = stems(&expected, "pdf");
    assert!(!pdf_names.is_empty(), "fixtures/expected/ に PDF が無い");
    for name in pdf_names {
        let path = expected.join(format!("{name}.pdf"));
        let data = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        for (index, page) in render_pdf(data, &name).into_iter().enumerate() {
            images.push((format!("pdf/{name}-{:02}.png", index + 1), page));
        }
    }

    let math = expected.join("math");
    let mut rendered = 0;
    for name in stems(&math, "json") {
        let path = math.join(format!("{name}.json"));
        let text =
            std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let value: serde_json::Value =
            serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        // 描けた式だけを比べる（失敗した式とエラーには画像が無い）
        if value["result"]["type"] != "rendered" {
            continue;
        }
        let svg = value["result"]["svg"]
            .as_str()
            .unwrap_or_else(|| panic!("{name}: svg が無い"));
        images.push((format!("math/{name}.png"), render_svg(svg, &name)));
        rendered += 1;
    }
    assert!(rendered > 0, "fixtures/expected/math/ に描けた式が無い");

    images
}

/// PDF の各ページを、白の背景の画像にする。
fn render_pdf(data: Vec<u8>, name: &str) -> Vec<RgbImage> {
    let pdf = hayro::hayro_syntax::Pdf::new(data)
        .unwrap_or_else(|e| panic!("{name}: PDF を読めない: {e:?}"));
    let cache = hayro::RenderCache::new();
    // フォントはすべて PDF に埋め込まれている（Typst が埋め込む）ので、標準フォントの解決は使わない
    let interpreter = hayro::hayro_interpret::InterpreterSettings::default();
    let settings = hayro::RenderSettings {
        x_scale: PDF_SCALE,
        y_scale: PDF_SCALE,
        bg_color: hayro::vello_cpu::color::palette::css::WHITE,
        ..Default::default()
    };
    let pages = pdf.pages();
    assert!(!pages.is_empty(), "{name}: ページが無い");
    pages
        .iter()
        .map(|page| {
            let pixmap = hayro::render(page, &cache, &interpreter, &settings);
            let (width, height) = (u32::from(pixmap.width()), u32::from(pixmap.height()));
            let mut image = RgbImage::new(width, height);
            for (pixel, rgba) in image.pixels_mut().zip(pixmap.take_unpremultiplied()) {
                *pixel = over_white(rgba.r, rgba.g, rgba.b, rgba.a);
            }
            image
        })
        .collect()
}

/// 数式の SVG を、白の背景の画像にする。
fn render_svg(svg: &str, name: &str) -> RgbImage {
    // Typst の SVG は字形を輪郭（path）で持つので、フォントを読まない。text の要素があると、
    // フォントの無い usvg は黙って描かないので、ここで止める
    assert!(!svg.contains("<text"), "{name}: SVG に text の要素がある");
    let tree = usvg::Tree::from_str(svg, &usvg::Options::default())
        .unwrap_or_else(|e| panic!("{name}: SVG を読めない: {e}"));
    let size = tree
        .size()
        .scale_by(MATH_SCALE)
        .unwrap_or_else(|| panic!("{name}: 画像の大きさを決められない"))
        .to_int_size();
    let mut pixmap = tiny_skia::Pixmap::new(size.width(), size.height())
        .unwrap_or_else(|| panic!("{name}: 大きさ 0 の画像になる"));
    pixmap.fill(tiny_skia::Color::WHITE);
    resvg::render(
        &tree,
        tiny_skia::Transform::from_scale(MATH_SCALE, MATH_SCALE),
        &mut pixmap.as_mut(),
    );
    let mut image = RgbImage::new(size.width(), size.height());
    for (pixel, rgba) in image.pixels_mut().zip(pixmap.pixels()) {
        let rgba = rgba.demultiply();
        *pixel = over_white(rgba.red(), rgba.green(), rgba.blue(), rgba.alpha());
    }
    image
}

/// 不透明度のある色を白の上に重ねた色。
fn over_white(r: u8, g: u8, b: u8, a: u8) -> Rgb<u8> {
    let blend = |c: u8| {
        let value = (u16::from(c) * u16::from(a) + 255 * (255 - u16::from(a)) + 127) / 255;
        u8::try_from(value).unwrap_or(u8::MAX)
    };
    Rgb([blend(r), blend(g), blend(b)])
}

/// 2 つの画像の違い。
#[derive(Debug, PartialEq, Eq)]
enum Difference {
    /// 大きさが違う。
    Size {
        expected: (u32, u32),
        actual: (u32, u32),
    },
    /// 違う画素がある。`pixels` は違う画素の数、`max_channel` は色の成分の差の最大。
    Pixels {
        pixels: usize,
        max_channel: u8,
        diff: RgbImage,
    },
}

/// 基準と実際の画像を比べ、許容差（`CHANNEL_TOLERANCE`・`MAX_DIFFERENT_PIXELS`）を超える違いがあれば返す。
fn compare(expected: &RgbImage, actual: &RgbImage) -> Option<Difference> {
    if expected.dimensions() != actual.dimensions() {
        return Some(Difference::Size {
            expected: expected.dimensions(),
            actual: actual.dimensions(),
        });
    }
    let mut pixels = 0;
    let mut max_channel = 0;
    let mut diff = RgbImage::new(expected.width(), expected.height());
    for ((e, a), d) in expected
        .pixels()
        .zip(actual.pixels())
        .zip(diff.pixels_mut())
    {
        let channel =
            e.0.iter()
                .zip(a.0.iter())
                .map(|(x, y)| x.abs_diff(*y))
                .max()
                .unwrap_or(0);
        max_channel = max_channel.max(channel);
        if channel > CHANNEL_TOLERANCE {
            pixels += 1;
            *d = Rgb([255, 0, 0]);
        } else {
            // 違わない画素は、基準を薄くして背景にする
            let luma = e.0.iter().map(|c| u16::from(*c)).sum::<u16>() / 3;
            let faded = u8::try_from(255 - (255 - luma) / 4).unwrap_or(u8::MAX);
            *d = Rgb([faded, faded, faded]);
        }
    }
    (pixels > MAX_DIFFERENT_PIXELS).then_some(Difference::Pixels {
        pixels,
        max_channel,
        diff,
    })
}

/// 小さくなるように圧縮して PNG で書き出す。
fn write_png(path: &Path, image: &RgbImage) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap_or_else(|e| panic!("{}: {e}", parent.display()));
    }
    let file = std::fs::File::create(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    PngEncoder::new_with_quality(
        std::io::BufWriter::new(file),
        CompressionType::Best,
        FilterType::Adaptive,
    )
    .write_image(
        image.as_raw(),
        image.width(),
        image.height(),
        image::ExtendedColorType::Rgb8,
    )
    .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
}

/// 基準の置き場にある PNG（基準からの相対パス）を名前順に返す。
fn baseline_files() -> Vec<String> {
    let mut files = Vec::new();
    for kind in ["pdf", "math"] {
        let dir = baseline_dir().join(kind);
        if !dir.exists() {
            continue;
        }
        files.extend(
            stems(&dir, "png")
                .into_iter()
                .map(|stem| format!("{kind}/{stem}.png")),
        );
    }
    files
}

#[test]
#[ignore = "時間がかかるので、pnpm test:visual で手で実行する（08 §2.5）"]
fn images_match_baseline() {
    let output = output_dir();
    if output.exists() {
        std::fs::remove_dir_all(&output).unwrap();
    }

    let images = render_all();
    let mut failures = Vec::new();
    for (relative, actual) in &images {
        let path = baseline_dir().join(relative);
        let stem = relative.trim_end_matches(".png");
        if !path.exists() {
            write_png(&output.join(format!("{stem}.actual.png")), actual);
            failures.push(format!("{relative}: 基準が無い"));
            continue;
        }
        let expected = image::open(&path)
            .unwrap_or_else(|e| panic!("{}: {e}", path.display()))
            .into_rgb8();
        match compare(&expected, actual) {
            None => {}
            Some(Difference::Size {
                expected,
                actual: size,
            }) => {
                write_png(&output.join(format!("{stem}.actual.png")), actual);
                failures.push(format!(
                    "{relative}: 大きさが違う（基準 {}x{} / 実際 {}x{}）",
                    expected.0, expected.1, size.0, size.1
                ));
            }
            Some(Difference::Pixels {
                pixels,
                max_channel,
                diff,
            }) => {
                write_png(&output.join(format!("{stem}.actual.png")), actual);
                write_png(&output.join(format!("{stem}.diff.png")), &diff);
                failures.push(format!(
                    "{relative}: {pixels} 画素が違う（色の差の最大 {max_channel}）"
                ));
            }
        }
    }

    // ページが減った・式を消したのに残っている基準も、更新漏れとして知らせる
    let produced: Vec<&str> = images
        .iter()
        .map(|(relative, _)| relative.as_str())
        .collect();
    for file in baseline_files() {
        if !produced.contains(&file.as_str()) {
            failures.push(format!("{file}: 対応する期待値が無い（基準が古い）"));
        }
    }

    assert!(
        failures.is_empty(),
        "見た目が基準と違う（{} 件）。実際の画像と差分は target/visual-regression/ にある。\
         意図した変更なら pnpm test:visual:update で基準を更新する（08 §2.5）:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

/// 基準を書き出す。通常のテストでは実行しない（`--ignored` を付けたときだけ）。
#[test]
#[ignore = "基準を更新するときだけ、pnpm test:visual:update で手で実行する（08 §2.5）"]
fn update_baseline() {
    // 描画の途中で失敗しても基準が消えないよう、先に全部を描く
    let images = render_all();
    let dir = baseline_dir();
    // 古い基準（減ったページなど）を残さないよう、置き場ごと作り直す
    if dir.exists() {
        std::fs::remove_dir_all(&dir).unwrap();
    }
    for (relative, image) in images {
        write_png(&dir.join(relative), &image);
    }
}

fn solid(width: u32, height: u32, value: u8) -> RgbImage {
    RgbImage::from_pixel(width, height, Rgb([value, value, value]))
}

#[test]
fn compare_accepts_identical_and_small_differences() {
    let expected = solid(10, 10, 255);
    assert_eq!(compare(&expected, &expected.clone()), None);

    // 許容差以下の色の差（アンチエイリアスの丸めの違い）は、全部の画素にあっても無視する
    let actual = solid(10, 10, 255 - CHANNEL_TOLERANCE);
    assert_eq!(compare(&expected, &actual), None);

    // 許容差を超える画素が MAX_DIFFERENT_PIXELS 個までなら無視する
    let mut actual = expected.clone();
    for x in 0..u32::try_from(MAX_DIFFERENT_PIXELS).unwrap() {
        actual.put_pixel(x, 0, Rgb([0, 0, 0]));
    }
    assert_eq!(compare(&expected, &actual), None);
}

#[test]
fn compare_reports_size_and_pixel_differences() {
    let expected = solid(10, 10, 255);
    assert_eq!(
        compare(&expected, &solid(10, 11, 255)),
        Some(Difference::Size {
            expected: (10, 10),
            actual: (10, 11),
        })
    );

    let mut actual = expected.clone();
    for x in 0..=u32::try_from(MAX_DIFFERENT_PIXELS).unwrap() {
        actual.put_pixel(x, 3, Rgb([255, 0, 255]));
    }
    let Some(Difference::Pixels {
        pixels,
        max_channel,
        diff,
    }) = compare(&expected, &actual)
    else {
        panic!("画素の違いとして報告されない");
    };
    assert_eq!(pixels, MAX_DIFFERENT_PIXELS + 1);
    assert_eq!(max_channel, 255);
    assert_eq!(*diff.get_pixel(0, 3), Rgb([255, 0, 0]));
    assert_eq!(*diff.get_pixel(0, 0), Rgb([255, 255, 255]));
}

#[test]
fn over_white_blends_alpha() {
    assert_eq!(over_white(0, 0, 0, 255), Rgb([0, 0, 0]));
    assert_eq!(over_white(0, 0, 0, 0), Rgb([255, 255, 255]));
    assert_eq!(over_white(0, 100, 255, 128), Rgb([127, 177, 255]));
}
