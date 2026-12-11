// 初版: Codex / GPT-6.2 Sol / 2026-12-05 (#549)

//! 表示用の縮小画像と、文書ごとのキャッシュ（03 §6.7）。

use std::collections::HashMap;
use std::io::Cursor;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::codecs::{jpeg::JpegEncoder, png::PngEncoder};
use image::{
    DynamicImage, ExtendedColorType, GenericImageView, ImageEncoder, ImageFormat, ImageReader,
    Rgba, RgbaImage,
};
use sha2::{Digest, Sha256};
use typst::foundations::Bytes;
use typst::visualize::{ExchangeFormat, Image, RasterImage};

const MAX_EDGE: u32 = 1024;
const CACHE_BYTES: usize = 32 * 1024 * 1024;

#[derive(Default)]
pub(crate) struct PreviewImageCache {
    entries: HashMap<String, CachedImage>,
    svg_bytes: usize,
}

struct CachedImage {
    original: [u8; 32],
    result: CachedResult,
}

enum CachedResult {
    Svg(Bytes),
    Original,
    OverBudget(usize),
}

impl PreviewImageCache {
    /// 今の文書で参照するものだけを残す。元画像のバイト列はキャッシュしない。
    pub(crate) fn retain(&mut self, keep: impl Fn(&str) -> bool) {
        self.entries.retain(|path, _| keep(path));
        self.svg_bytes = self.entries.values().map(CachedImage::byte_len).sum();
    }

    pub(crate) fn get(&mut self, path: &str, original: &Bytes) -> Option<Bytes> {
        self.get_or_resize(path, original, CACHE_BYTES, || {
            raster_format(path).and_then(|format| resize_image(original, format))
        })
    }

    fn get_or_resize(
        &mut self,
        path: &str,
        original: &Bytes,
        budget: usize,
        resize: impl FnOnce() -> Option<Bytes>,
    ) -> Option<Bytes> {
        let digest = Sha256::digest(original.as_slice()).into();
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
        let mut svg = resize().filter(|svg| svg.len() < original.len());
        let result = match &svg {
            Some(image) if image.len() > budget - self.svg_bytes => {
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

fn resize_image(original: &Bytes, format: ImageFormat) -> Option<Bytes> {
    let typst_format = match format {
        ImageFormat::Jpeg => ExchangeFormat::Jpg,
        ImageFormat::Png => ExchangeFormat::Png,
        ImageFormat::WebP => ExchangeFormat::Webp,
        _ => return None,
    };
    let (width, height) = ImageReader::with_format(Cursor::new(original), format)
        .into_dimensions()
        .ok()?;
    if width.max(height) <= MAX_EDGE {
        return None;
    }

    // Typst と同じ向き・密度・色プロファイルを使う。
    let raster = RasterImage::plain(original.clone(), typst_format).ok()?;
    let pixels = raster.dynamic();
    let mut compressed = Vec::new();
    let mime = if format == ImageFormat::Jpeg {
        let scaled = pixels.thumbnail(MAX_EDGE, MAX_EDGE);
        let mut encoder = JpegEncoder::new_with_quality(&mut compressed, 82);
        if let Some(icc) = raster.icc() {
            encoder.set_icc_profile(icc.as_slice().to_vec()).ok()?;
        }
        encoder.encode_image(&scaled).ok()?;
        "image/jpeg"
    } else {
        let mut encoder = PngEncoder::new(&mut compressed);
        if let Some(icc) = raster.icc() {
            if pixels.color().channel_count() < 3 {
                return None;
            }
            encoder.set_icc_profile(icc.as_slice().to_vec()).ok()?;
        }
        let scaled = thumbnail_rgba(pixels, MAX_EDGE);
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

    // 画素を減らしても、組版で使う縦横比と自然寸法は変えない。
    let width = raster.width();
    let height = raster.height();
    let dpi = raster.dpi().unwrap_or(Image::DEFAULT_DPI);
    let svg_width = f64::from(width) * Image::USVG_DEFAULT_DPI / dpi;
    let svg_height = f64::from(height) * Image::USVG_DEFAULT_DPI / dpi;
    let encoded = STANDARD.encode(compressed);
    Some(Bytes::from_string(format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{svg_width}" height="{svg_height}" viewBox="0 0 {width} {height}"><image width="{width}" height="{height}" preserveAspectRatio="none" xlink:href="data:{mime};base64,{encoded}"/></svg>"#
    )))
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
        let original = Bytes::new(b"original photo");
        let make_preview = || Some(Bytes::new(b"svg"));

        assert!(
            cache
                .get_or_resize("first", &original, 5, make_preview)
                .is_some()
        );
        assert!(
            cache
                .get_or_resize("second", &original, 5, make_preview)
                .is_none()
        );
        assert!(
            cache
                .get_or_resize("second", &original, 5, || {
                    panic!("空き容量が変わるまで縮小しない");
                })
                .is_none()
        );

        cache.retain(|path| path == "second");
        assert!(
            cache
                .get_or_resize("second", &original, 5, make_preview)
                .is_some()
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
