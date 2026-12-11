// 初版: Codex / GPT-6.2 Sol / 2026-12-05 (#549)

//! 表示用の縮小画像と、文書ごとのキャッシュ（03 §6.7）。

use std::collections::HashMap;
use std::io::Cursor;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::codecs::{
    jpeg::{JpegDecoder, JpegEncoder},
    png::{PngDecoder, PngEncoder},
    webp::WebPDecoder,
};
use image::{
    DynamicImage, ExtendedColorType, GenericImageView, ImageDecoder, ImageEncoder, ImageFormat,
    ImageReader, Limits, Rgba, RgbaImage,
};
use sha2::{Digest, Sha256};
use typst::foundations::Bytes;
use typst::visualize::{ExchangeFormat, Image, RasterImage};

const PREVIEW_MAX_EDGE: u32 = 1024;
/// エディタが要求できる長辺の上限（03 §6.7）。
pub const MAX_EDITOR_IMAGE_EDGE: u32 = 2048;
const CACHE_BYTES: usize = 32 * 1024 * 1024;

/// 元画像の内容とパスで、表示用に縮小した SVG を再利用する。
#[derive(Debug, Default)]
pub struct PreviewImageCache {
    entries: HashMap<String, CachedImage>,
    svg_bytes: usize,
}

#[derive(Debug)]
struct CachedImage {
    original: [u8; 32],
    result: CachedResult,
}

#[derive(Debug)]
enum CachedResult {
    Svg(Bytes),
    Original,
    OverBudget(usize),
}

#[derive(Clone, Copy)]
enum CacheOverflow {
    UseOriginal,
    ReturnUncached,
}

impl PreviewImageCache {
    /// 今の文書で参照するものだけを残す。元画像のバイト列はキャッシュしない。
    pub(crate) fn retain(&mut self, keep: impl Fn(&str) -> bool) {
        self.entries.retain(|path, _| keep(path));
        self.svg_bytes = self.entries.values().map(CachedImage::byte_len).sum();
    }

    pub(crate) fn get(&mut self, path: &str, original: &Bytes) -> Option<Bytes> {
        self.get_or_resize(
            path,
            original.as_slice(),
            CACHE_BYTES,
            CacheOverflow::UseOriginal,
            || {
                let svg = resize_preview_image(original, raster_format(path)?)?;
                (svg.len() < original.len()).then_some(svg)
            },
        )
    }

    /// エディタ向けに縮小した SVG を返す。キャッシュは同じ文書・同じ長辺の要求で使い回す。
    /// 元画像の内容とメディアタイプを渡す（パスはキャッシュの鍵としてだけ使う）。
    #[must_use]
    pub fn get_for_editor(
        &mut self,
        path: &str,
        original: &[u8],
        media_type: &str,
        max_edge: u32,
    ) -> Option<Bytes> {
        if !(1..=MAX_EDITOR_IMAGE_EDGE).contains(&max_edge) {
            return None;
        }
        let format = match media_type {
            "image/jpeg" => ImageFormat::Jpeg,
            "image/png" => ImageFormat::Png,
            "image/webp" => ImageFormat::WebP,
            _ => return None,
        };
        self.get_or_resize(
            path,
            original,
            CACHE_BYTES,
            CacheOverflow::ReturnUncached,
            || resize_editor_image(original, format, max_edge),
        )
    }

    fn get_or_resize(
        &mut self,
        path: &str,
        original: &[u8],
        budget: usize,
        overflow: CacheOverflow,
        resize: impl FnOnce() -> Option<Bytes>,
    ) -> Option<Bytes> {
        let digest = Sha256::digest(original).into();
        let free = budget - self.svg_bytes;
        if let Some(cached) = self
            .entries
            .get(path)
            .filter(|cached| cached.original == digest)
        {
            match &cached.result {
                CachedResult::Svg(svg) => return Some(svg.clone()),
                CachedResult::Original => return None,
                CachedResult::OverBudget(bytes) if *bytes > free => return None,
                CachedResult::OverBudget(_) => {}
            }
        }
        if let Some(old) = self.entries.remove(path) {
            self.svg_bytes -= old.byte_len();
        }
        let mut svg = resize();
        let result = match &svg {
            Some(image) if image.len() > budget - self.svg_bytes => {
                if matches!(overflow, CacheOverflow::ReturnUncached) {
                    return svg;
                }
                let needed = image.len();
                svg = None;
                CachedResult::OverBudget(needed)
            }
            Some(image) => {
                self.svg_bytes += image.len();
                CachedResult::Svg(image.clone())
            }
            None => CachedResult::Original,
        };
        self.entries.insert(
            path.into(),
            CachedImage {
                original: digest,
                result,
            },
        );
        svg
    }
}

impl CachedImage {
    fn byte_len(&self) -> usize {
        match &self.result {
            CachedResult::Svg(svg) => svg.len(),
            _ => 0,
        }
    }
}

pub(crate) fn raster_format(path: &str) -> Option<ImageFormat> {
    let (_, extension) = path.rsplit_once('.')?;
    match ImageFormat::from_extension(extension)? {
        format @ (ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP) => Some(format),
        _ => None,
    }
}

struct ResizedImage {
    compressed: Vec<u8>,
    mime: &'static str,
    width: u32,
    height: u32,
}

fn resize_preview_image(original: &Bytes, format: ImageFormat) -> Option<Bytes> {
    let typst_format = match format {
        ImageFormat::Jpeg => ExchangeFormat::Jpg,
        ImageFormat::Png => ExchangeFormat::Png,
        ImageFormat::WebP => ExchangeFormat::Webp,
        _ => return None,
    };
    let (width, height) = ImageReader::with_format(Cursor::new(original), format)
        .into_dimensions()
        .ok()?;
    if width.max(height) <= PREVIEW_MAX_EDGE {
        return None;
    }

    // 組版での向き・密度・色プロファイルは Typst の読み方にそろえる。
    let raster = RasterImage::plain(original.clone(), typst_format).ok()?;
    let icc = raster.icc().map(|profile| profile.as_slice().to_vec());
    let thumbnail = encode_thumbnail(raster.dynamic(), format, PREVIEW_MAX_EDGE, icc)?;
    Some(thumbnail.into_svg(Some(raster.dpi().unwrap_or(Image::DEFAULT_DPI))))
}

fn resize_editor_image(original: &[u8], format: ImageFormat, max_edge: u32) -> Option<Bytes> {
    let input = Cursor::new(original);
    match format {
        ImageFormat::Jpeg => {
            decode_editor_thumbnail(JpegDecoder::new(input).ok()?, format, max_edge)
        }
        ImageFormat::Png => {
            let decoder = PngDecoder::with_limits(input, Limits::default()).ok()?;
            if decoder.is_apng().ok()? || png_has_color_chunks(original)? {
                return None;
            }
            decode_editor_thumbnail(decoder, format, max_edge)
        }
        ImageFormat::WebP => {
            let decoder = WebPDecoder::new(input).ok()?;
            if decoder.has_animation() {
                return None;
            }
            decode_editor_thumbnail(decoder, format, max_edge)
        }
        _ => None,
    }
}

/// PNG エンコーダーが書けない色のチャンクを、画素データより前だけで探す。
/// CRC と PNG の構造はデコーダーで検査済み。ここではチャンクの境界だけをたどる。
fn png_has_color_chunks(input: &[u8]) -> Option<bool> {
    let mut chunks = input.get(8..)?;
    loop {
        let (header, rest) = chunks.split_at_checked(8)?;
        match &header[4..] {
            b"IDAT" => return Some(false),
            b"gAMA" | b"cHRM" | b"cICP" => return Some(true),
            _ => {}
        }
        let size = usize::try_from(u32::from_be_bytes(header[..4].try_into().ok()?)).ok()?;
        chunks = rest.get(size.checked_add(4)?..)?;
    }
}

fn decode_editor_thumbnail(
    mut decoder: impl ImageDecoder,
    format: ImageFormat,
    max_edge: u32,
) -> Option<Bytes> {
    let (width, height) = decoder.dimensions();
    if width.max(height) <= max_edge {
        return None;
    }
    let mut limits = Limits::default();
    decoder.set_limits(limits.clone()).ok()?;
    // デコーダーが割り当ての上限を適用しない形式でも、出力バッファの大きさは先に調べる。
    limits.reserve(decoder.total_bytes()).ok()?;
    let icc = decoder
        .icc_profile()
        .ok()?
        .filter(|profile| !profile.is_empty());
    let orientation = decoder.orientation().ok()?;
    // エディタの元画素は Typst のメモ化キャッシュに入れず、この要求内だけで使う。
    let mut pixels = DynamicImage::from_decoder(decoder).ok()?;
    pixels.apply_orientation(orientation);
    Some(encode_thumbnail(&pixels, format, max_edge, icc)?.into_svg(None))
}

fn encode_thumbnail(
    pixels: &DynamicImage,
    format: ImageFormat,
    max_edge: u32,
    icc: Option<Vec<u8>>,
) -> Option<ResizedImage> {
    let mut compressed = Vec::new();
    let mime = if format == ImageFormat::Jpeg {
        let scaled = pixels.thumbnail(max_edge, max_edge);
        let mut encoder = JpegEncoder::new_with_quality(&mut compressed, 82);
        if let Some(icc) = icc {
            encoder.set_icc_profile(icc).ok()?;
        }
        encoder.encode_image(&scaled).ok()?;
        "image/jpeg"
    } else {
        let mut encoder = PngEncoder::new(&mut compressed);
        if let Some(icc) = icc {
            if pixels.color().channel_count() < 3 {
                return None;
            }
            encoder.set_icc_profile(icc).ok()?;
        }
        let scaled = thumbnail_rgba(pixels, max_edge);
        encoder
            .write_image(
                scaled.as_raw(),
                scaled.width(),
                scaled.height(),
                ExtendedColorType::Rgba8,
            )
            .ok()?;
        "image/png"
    };

    Some(ResizedImage {
        compressed,
        mime,
        width: pixels.width(),
        height: pixels.height(),
    })
}

impl ResizedImage {
    /// 縮小しても自然寸法を保つ。組版は Typst の DPI、エディタは画像の画素数を使う。
    fn into_svg(self, dpi: Option<f64>) -> Bytes {
        let Self {
            compressed,
            mime,
            width,
            height,
        } = self;
        let natural_size = |side| match dpi {
            Some(dpi) => f64::from(side) * Image::USVG_DEFAULT_DPI / dpi,
            None => f64::from(side),
        };
        let svg_width = natural_size(width);
        let svg_height = natural_size(height);
        let encoded = STANDARD.encode(compressed);
        Bytes::from_string(format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{svg_width}" height="{svg_height}" viewBox="0 0 {width} {height}"><image width="{width}" height="{height}" preserveAspectRatio="none" xlink:href="data:{mime};base64,{encoded}"/></svg>"#
        ))
    }
}

/// 透過部分の RGB が輪郭に混ざらないよう、アルファを掛けた色を平均する。
fn thumbnail_rgba(source: &DynamicImage, max_edge: u32) -> RgbaImage {
    if !source.color().has_alpha() {
        return source.thumbnail(max_edge, max_edge).into_rgba8();
    }

    let (width, height) = source.dimensions();
    let longest = u64::from(width.max(height));
    let fit = |side| {
        let scaled = (u64::from(side) * u64::from(max_edge) + longest / 2) / longest;
        u32::try_from(scaled.max(1)).unwrap_or(max_edge)
    };
    let scaled = image::imageops::thumbnail(&PremultipliedImage(source), fit(width), fit(height));
    RgbaImage::from_fn(scaled.width(), scaled.height(), |x, y| {
        let [red, green, blue, alpha] = scaled.get_pixel(x, y).0;
        if alpha == 0 {
            return Rgba([0, 0, 0, 0]);
        }
        let color = |channel| u8::try_from((channel * 255 + alpha / 2) / alpha).unwrap_or(u8::MAX);
        let opacity = u8::try_from((alpha + 127) / 255).unwrap_or(u8::MAX);
        Rgba([color(red), color(green), color(blue), opacity])
    })
}

/// アルファを掛けた画素を読み出す。元画像と同じ大きさの中間バッファを省く。
struct PremultipliedImage<'a>(&'a DynamicImage);

impl GenericImageView for PremultipliedImage<'_> {
    type Pixel = Rgba<u32>;

    fn dimensions(&self) -> (u32, u32) {
        self.0.dimensions()
    }

    fn get_pixel(&self, x: u32, y: u32) -> Self::Pixel {
        let [red, green, blue, alpha] = self.0.get_pixel(x, y).0.map(u32::from);
        // 色とアルファを同じ尺度（0〜65,025）にして丸め誤差を抑える。
        Rgba([red * alpha, green * alpha, blue * alpha, alpha * 255])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_over_budget_result_until_space_is_available() {
        let mut cache = PreviewImageCache::default();
        let original = b"original photo";
        let make_preview = || Some(Bytes::new(b"svg"));

        assert!(
            cache
                .get_or_resize(
                    "first",
                    original,
                    5,
                    CacheOverflow::UseOriginal,
                    make_preview
                )
                .is_some()
        );
        assert!(
            cache
                .get_or_resize(
                    "second",
                    original,
                    5,
                    CacheOverflow::UseOriginal,
                    make_preview
                )
                .is_none()
        );
        assert!(
            cache
                .get_or_resize("second", original, 5, CacheOverflow::UseOriginal, || {
                    panic!("空き容量が変わるまで縮小しない");
                })
                .is_none()
        );

        cache.retain(|path| path == "second");
        assert!(
            cache
                .get_or_resize(
                    "second",
                    original,
                    5,
                    CacheOverflow::UseOriginal,
                    make_preview
                )
                .is_some()
        );
    }

    #[test]
    fn editor_serves_uncached_thumbnail_when_budget_is_full() {
        let mut cache = PreviewImageCache::default();
        let original = b"original photo";
        let make_preview = || Some(Bytes::new(b"svg"));
        for path in ["first", "second"] {
            let svg = cache
                .get_or_resize(
                    path,
                    original,
                    5,
                    CacheOverflow::ReturnUncached,
                    make_preview,
                )
                .unwrap();
            assert_eq!(svg.as_slice(), b"svg");
        }
        assert_eq!(cache.svg_bytes, 3);
        assert!(cache.entries.contains_key("first"));
        assert!(!cache.entries.contains_key("second"));
    }

    #[test]
    fn editor_keeps_original_png_when_gamma_cannot_be_preserved() {
        let original = RgbaImage::from_pixel(16, 8, Rgba([128, 128, 128, 255]));
        let mut png = Vec::new();
        PngEncoder::new(&mut png)
            .write_image(original.as_raw(), 16, 8, ExtendedColorType::Rgba8)
            .unwrap();

        // IHDR の直後に gAMA=1.0 を追加する。
        let gamma_chunk = b"\x00\x00\x00\x04\x67\x41\x4d\x41\x00\x01\x86\xa0\x31\xe8\x96\x5f";
        assert_eq!(png_has_color_chunks(&png), Some(false));
        drop(png.splice(33..33, gamma_chunk.iter().copied()));
        assert_eq!(png_has_color_chunks(&png), Some(true));
        assert!(resize_editor_image(&png, ImageFormat::Png, 4).is_none());
    }

    #[test]
    fn editor_applies_exif_orientation_to_thumbnail_and_intrinsic_size() {
        let pixels = image::RgbImage::from_pixel(16, 8, image::Rgb([192, 128, 64]));
        let mut jpeg = Vec::new();
        let mut encoder = JpegEncoder::new(&mut jpeg);
        // TIFF の EXIF タグ Orientation=6（右に 90 度回転）。
        let exif = b"II\x2a\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x06\x00\x00\x00\x00\x00\x00\x00";
        encoder.set_exif_metadata(exif.to_vec()).unwrap();
        encoder.encode_image(&pixels).unwrap();

        let svg = resize_editor_image(&jpeg, ImageFormat::Jpeg, 4).unwrap();
        let svg = std::str::from_utf8(svg.as_slice()).unwrap();
        assert!(svg.contains(r#"width="8" height="16""#));
        let (_, base64) = svg.split_once("data:image/jpeg;base64,").unwrap();
        let (base64, _) = base64.split_once('"').unwrap();
        let raster = image::load_from_memory_with_format(
            &STANDARD.decode(base64).unwrap(),
            ImageFormat::Jpeg,
        )
        .unwrap();
        assert_eq!(raster.dimensions(), (2, 4));
    }

    #[test]
    fn editor_svg_keeps_intrinsic_size_and_embeds_a_smaller_raster() {
        let original = RgbaImage::from_pixel(16, 8, Rgba([192, 128, 64, 255]));
        let mut png = Vec::new();
        PngEncoder::new(&mut png)
            .write_image(original.as_raw(), 16, 8, ExtendedColorType::Rgba8)
            .unwrap();

        let mut cache = PreviewImageCache::default();
        // 拡張子が中身と違っても縮小できる。
        let svg = cache
            .get_for_editor("assets/a.jpg", &png, "image/png", 4)
            .unwrap();
        let svg = std::str::from_utf8(svg.as_slice()).unwrap();
        assert!(svg.contains(r#"width="16" height="8""#));
        let (_, encoded) = svg.split_once("data:image/png;base64,").unwrap();
        let (encoded, _) = encoded.split_once('"').unwrap();
        let raster = image::load_from_memory_with_format(
            &STANDARD.decode(encoded).unwrap(),
            ImageFormat::Png,
        )
        .unwrap();
        assert_eq!(raster.dimensions(), (4, 2));

        // 同じパスでも中身が変わっていれば再評価する。
        assert!(
            cache
                .get_for_editor("assets/a.jpg", b"broken", "image/png", 4)
                .is_none()
        );
        // 小さい画像は、そのまま返せるようにしておく。
        assert!(
            cache
                .get_for_editor("assets/small.png", &png, "image/png", 16)
                .is_none()
        );
    }

    #[test]
    fn transparent_pixels_do_not_darken_a_thumbnail_edge() {
        let original = RgbaImage::from_fn(2, 2, |x, _| {
            if x == 0 {
                Rgba([255, 255, 255, 255])
            } else {
                Rgba([0, 0, 0, 0])
            }
        });
        let thumbnail = thumbnail_rgba(&DynamicImage::ImageRgba8(original), 1);
        assert_eq!(thumbnail.dimensions(), (1, 1));
        assert_eq!(thumbnail.get_pixel(0, 0), &Rgba([255, 255, 255, 128]));
    }
}
