// 初版: Claude Code / Opus 5.5 / 2026-12-01 (#488)

//! 置き場に取り込む画像の読み込みと形式の判定（`docs/03_rust_engine.md` §5、`docs/05_document_model.md` §4.1）。
//!
//! 形式は拡張子ではなく中身で判定する。ID は `assets/<SHA-256 の 16 進>.<形式の拡張子>` で、同じ中身なら同じ ID になる。

use std::fmt::Write as _;
use std::fs::{self, File};
use std::path::Path;

use sha2::{Digest, Sha256};
use tepst_model::TepstError;

use crate::{CopyError, Limits, copy_limited};

/// 取り込める画像の形式（#486 の 5）。
///
/// 値は [`IMAGE_MEDIA_TYPES`] の添字（Tauri の応答の末尾の 1 バイト）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum ImageFormat {
    Png = 0,
    Jpeg = 1,
    Gif = 2,
    Webp = 3,
    Svg = 4,
}

impl ImageFormat {
    /// 先頭のバイト列（SVG は最初の要素の名前）から形式を判定する。
    fn detect(data: &[u8]) -> Option<Self> {
        if data.starts_with(b"\x89PNG\r\n\x1a\n") {
            Some(Self::Png)
        } else if data.starts_with(b"\xff\xd8\xff") {
            Some(Self::Jpeg)
        } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
            Some(Self::Gif)
        } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP".as_slice()) {
            Some(Self::Webp)
        } else if is_svg(data) {
            Some(Self::Svg)
        } else {
            None
        }
    }

    /// すべての形式。
    #[cfg(test)]
    const ALL: [Self; 5] = [Self::Png, Self::Jpeg, Self::Gif, Self::Webp, Self::Svg];

    /// 選んだファイルに許す拡張子。先頭は ID に使う拡張子。
    fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Png => &["png"],
            Self::Jpeg => &["jpg", "jpeg", "jpe", "jfif"],
            Self::Gif => &["gif"],
            Self::Webp => &["webp"],
            Self::Svg => &["svg"],
        }
    }

    /// ID に使う拡張子。
    fn extension(self) -> &'static str {
        self.extensions()[0]
    }

    /// 選ばれたファイルの拡張子が、この形式のものか（大文字と小文字を区別しない）。
    fn accepts_extension(self, extension: &str) -> bool {
        self.extensions()
            .iter()
            .any(|allowed| extension.eq_ignore_ascii_case(allowed))
    }
}

/// 取り込めるファイルの拡張子（ダイアログの絞り込みに使う）。形式ごとの `extensions` を、形式の順に並べたもの。
pub const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "jpe", "jfif", "gif", "webp", "svg"];

/// 表示に使うメディアタイプ。形式の順に並べたもの（Tauri は、この添字を応答の末尾の 1 バイトで渡す。03 §5.1）。
pub const IMAGE_MEDIA_TYPES: [&str; 5] = [
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/svg+xml",
];

/// エディタに表示するために、置き場から読んだ画像（#490）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetImage {
    /// 中身。
    pub data: Vec<u8>,
    /// 中身で判定した形式。拡張子は見ない。
    format: ImageFormat,
}

impl AssetImage {
    /// 中身で形式を判定する。取り込める形式（#486 の 5）でなければ [`TepstError::InvalidDocument`] を返す。
    pub(crate) fn from_data(id: &str, data: Vec<u8>) -> Result<Self, TepstError> {
        let format = ImageFormat::detect(&data).ok_or_else(|| TepstError::InvalidDocument {
            message: format!(
                "{id} は、表示できる形式（PNG・JPEG・GIF・WebP・SVG）の画像ではありません"
            ),
        })?;
        Ok(Self { data, format })
    }

    /// エンジンが生成した表示用の SVG。
    pub(crate) fn editor_svg(data: Vec<u8>) -> Self {
        Self {
            data,
            format: ImageFormat::Svg,
        }
    }

    /// メディアタイプ（Blob の `type`。[`IMAGE_MEDIA_TYPES`] のどれか）。
    #[must_use]
    pub fn media_type(&self) -> &'static str {
        match self.format {
            ImageFormat::Png => "image/png",
            ImageFormat::Jpeg => "image/jpeg",
            ImageFormat::Gif => "image/gif",
            ImageFormat::Webp => "image/webp",
            ImageFormat::Svg => "image/svg+xml",
        }
    }

    /// [`IMAGE_MEDIA_TYPES`] での添字。
    #[must_use]
    pub fn media_type_index(&self) -> u8 {
        self.format as u8
    }
}

/// 取り込む画像の中身と、置き場でのファイル名。
#[derive(Debug)]
pub(crate) struct ImageData {
    /// `<SHA-256 の 16 進>.<形式の拡張子>`。
    pub(crate) name: String,
    /// 中身の SHA-256。
    pub(crate) digest: [u8; 32],
    /// 中身。
    pub(crate) data: Vec<u8>,
}

impl ImageData {
    /// ダイアログで選んだファイルを読む。上限を超えるファイルは、全部を読む前に止める。
    pub(crate) fn from_file(path: &Path, limits: Limits) -> Result<Self, TepstError> {
        let read_error = |error: std::io::Error| TepstError::Io {
            message: format!("画像 {} を読めません: {error}", path.display()),
        };
        // 開くと止まるもの（名前付きパイプなど）を開かないように、先に種類を確かめる
        let metadata = fs::metadata(path).map_err(read_error)?;
        if !metadata.is_file() {
            return Err(invalid_image("通常のファイルではありません"));
        }
        if metadata.len() > limits.entry {
            return Err(too_large(limits));
        }
        let mut file = File::open(path).map_err(read_error)?;
        // 申告されたサイズは信用せず、読んだバイト数でも止める
        let (mut data, mut total) = (Vec::new(), 0);
        copy_limited(&mut file, &mut data, limits, &mut total).map_err(|error| match error {
            CopyError::Read(error) | CopyError::Write(error) => read_error(error),
            CopyError::EntryTooLarge | CopyError::TotalTooLarge => too_large(limits),
        })?;
        let extension = path
            .extension()
            .map(|extension| extension.to_string_lossy().into_owned())
            .unwrap_or_default();
        Self::new(data, Some(&extension))
    }

    /// 貼り付け・ドロップされたバイト列から作る。
    pub(crate) fn from_bytes(data: &[u8], limits: Limits) -> Result<Self, TepstError> {
        if data.len() as u64 > limits.entry {
            return Err(too_large(limits));
        }
        Self::new(data.to_vec(), None)
    }

    fn new(data: Vec<u8>, extension: Option<&str>) -> Result<Self, TepstError> {
        let format = ImageFormat::detect(&data).ok_or_else(|| {
            invalid_image("対応していない形式です（PNG・JPEG・GIF・WebP・SVG だけを取り込めます）")
        })?;
        if let Some(extension) = extension
            && !format.accepts_extension(extension)
        {
            return Err(invalid_image(format!(
                "拡張子（{extension}）が、中身の形式（{}）と合いません",
                format.extension()
            )));
        }
        let digest: [u8; 32] = Sha256::digest(&data).into();
        let mut name = String::with_capacity(digest.len() * 2 + 5);
        for byte in digest {
            let _ = write!(name, "{byte:02x}");
        }
        name.push('.');
        name.push_str(format.extension());
        Ok(Self { name, digest, data })
    }
}

/// 形式・大きさが合わず、取り込めない画像。
pub(crate) fn invalid_image(message: impl std::fmt::Display) -> TepstError {
    TepstError::InvalidDocument {
        message: format!("画像を取り込めません: {message}"),
    }
}

fn too_large(limits: Limits) -> TepstError {
    invalid_image(format!("大きすぎます（上限 {} バイト）", limits.entry))
}

/// UTF-8 の XML で、最初の要素が `svg`（接頭辞付きを含む）か。
fn is_svg(data: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(data) else {
        return false;
    };
    let mut rest = text.strip_prefix('\u{feff}').unwrap_or(text);
    loop {
        rest = rest.trim_start_matches([' ', '\t', '\r', '\n']);
        let skipped = if let Some(body) = rest.strip_prefix("<!--") {
            body.split_once("-->").map(|(_, after)| after)
        } else if let Some(body) = rest.strip_prefix("<?") {
            body.split_once("?>").map(|(_, after)| after)
        } else if let Some(body) = rest.strip_prefix("<!DOCTYPE") {
            skip_doctype(body)
        } else {
            return rest.strip_prefix('<').is_some_and(|body| {
                let end = body.find([' ', '\t', '\r', '\n', '/', '>']);
                let name = end.map_or("", |end| &body[..end]);
                name.rsplit(':').next() == Some("svg")
            });
        };
        match skipped {
            Some(after) => rest = after,
            None => return false,
        }
    }
}

/// `<!DOCTYPE` の後から、宣言を閉じる `>` の後までを飛ばす。内部サブセット・引用符・コメントの中の `>` は数えない。
fn skip_doctype(mut rest: &str) -> Option<&str> {
    let mut in_subset = false;
    loop {
        let at = rest.find(['[', ']', '"', '\'', '>', '<'])?;
        let symbol = rest[at..].chars().next()?;
        let after = &rest[at + symbol.len_utf8()..];
        rest = match symbol {
            '"' | '\'' => after.split_once(symbol)?.1,
            '[' => {
                in_subset = true;
                after
            }
            ']' => {
                in_subset = false;
                after
            }
            '<' if after.starts_with("!--") => after[3..].split_once("-->")?.1,
            '<' if after.starts_with('?') => after.split_once("?>")?.1,
            '>' if !in_subset => return Some(after),
            _ => after,
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::LIMITS;

    const PNG: &[u8] = include_bytes!("../tests/images/tiny.png");
    const JPEG: &[u8] = include_bytes!("../tests/images/tiny.jpg");
    const GIF: &[u8] = include_bytes!("../tests/images/tiny.gif");
    const WEBP: &[u8] = include_bytes!("../tests/images/tiny.webp");
    const SVG: &[u8] = include_bytes!("../tests/images/tiny.svg");

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("tepst-native-import-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn detects_the_format_from_the_content() {
        for (data, format) in [
            (PNG, ImageFormat::Png),
            (JPEG, ImageFormat::Jpeg),
            (GIF, ImageFormat::Gif),
            (WEBP, ImageFormat::Webp),
            (SVG, ImageFormat::Svg),
        ] {
            assert_eq!(ImageFormat::detect(data), Some(format));
        }
        for data in [
            &b""[..],
            b"text",
            b"\x89PNG",
            b"GIF8",
            b"RIFF\0\0\0\0WAVE",
            b"%PDF-1.7",
            b"BM\0\0",
            b"\x1f\x8b\x08",
        ] {
            assert_eq!(ImageFormat::detect(data), None, "{data:?}");
        }
    }

    #[test]
    fn detects_svg_by_the_root_element() {
        for text in [
            "<svg/>",
            "<svg>",
            "\u{feff}<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
            " \r\n<?xml version=\"1.0\"?>\n<!-- <html> -->\n<svg\n/>",
            "<s:svg xmlns:s=\"http://www.w3.org/2000/svg\"/>",
            "<!DOCTYPE svg PUBLIC \"-//W3C//DTD SVG 1.1//EN\" \"a>b\"><svg/>",
            "<!DOCTYPE svg [ <!ENTITY a \"]>\"> <!-- don't > ] --> <?p ' ] ?> ]><svg/>",
        ] {
            assert_eq!(
                ImageFormat::detect(text.as_bytes()),
                Some(ImageFormat::Svg),
                "{text}"
            );
        }
        for text in [
            "svg",
            "<svg",
            "<svgx/>",
            "<html><svg/></html>",
            "<!-- <svg/>",
            "<?xml <svg/>",
            "<!DOCTYPE svg [ <svg/>",
            "<!DOCTYPE html><html/>",
            "<:svgs/>",
        ] {
            assert_eq!(ImageFormat::detect(text.as_bytes()), None, "{text}");
        }
        // UTF-16 は受け付けない
        let utf16: Vec<u8> = "\u{feff}<svg/>"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert_eq!(ImageFormat::detect(&utf16), None);
    }

    // ダイアログに出す拡張子は、取り込める拡張子と過不足なく同じ（出しておいて断らない・取り込めるものを隠さない）
    #[test]
    fn dialog_extensions_are_exactly_the_accepted_ones() {
        let accepted: Vec<&str> = ImageFormat::ALL
            .iter()
            .flat_map(|format| format.extensions().iter().copied())
            .collect();
        assert_eq!(IMAGE_EXTENSIONS, accepted.as_slice());
    }

    #[test]
    fn names_images_by_hash_and_format() {
        let dir = temp_dir("names");
        for (file, data, extension) in [
            ("A.PNG", PNG, "png"),
            ("a.JPEG", JPEG, "jpg"),
            ("a.jpg", JPEG, "jpg"),
            ("a.jpe", JPEG, "jpg"),
            ("a.JFIF", JPEG, "jpg"),
            ("a.Gif", GIF, "gif"),
            ("a.webp", WEBP, "webp"),
            ("a.svg", SVG, "svg"),
        ] {
            let path = dir.join(file);
            fs::write(&path, data).unwrap();
            let image = ImageData::from_file(&path, LIMITS).unwrap();
            let (stem, actual) = image.name.split_once('.').unwrap();
            assert_eq!(actual, extension, "{file}");
            assert_eq!(stem.len(), 64);
            assert!(
                stem.bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
            );
            assert!(tepst_render::is_asset_path(&format!(
                "assets/{}",
                image.name
            )));
            assert_eq!(image.data, data);
            // バイト列でも同じ名前になる
            assert_eq!(
                ImageData::from_bytes(data, LIMITS).unwrap().name,
                image.name
            );
            fs::remove_file(&path).unwrap();
        }
        // fixtures/assets/ の名前と同じ形（中身の SHA-256）
        let fixture = "20d31718e3eda244e797a60f6e9da45981d0c7956d9be5ca49ad81a6a9ad222c.png";
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/assets")
            .join(fixture);
        assert_eq!(ImageData::from_file(&path, LIMITS).unwrap().name, fixture);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_disguised_and_unsupported_files() {
        let dir = temp_dir("disguised");
        for (file, data) in [
            ("a.png", JPEG),
            ("a.jpg", PNG),
            ("a.svg", PNG),
            ("a.png", SVG),
            ("a.txt", PNG),
            ("png", PNG),
            ("a.png", b"not an image"),
            ("a.png", b""),
        ] {
            let path = dir.join(file);
            fs::write(&path, data).unwrap();
            let error = ImageData::from_file(&path, LIMITS).unwrap_err();
            assert!(
                matches!(error, TepstError::InvalidDocument { .. }),
                "{file}: {error:?}"
            );
        }
        assert!(matches!(
            ImageData::from_bytes(b"%PDF-1.7", LIMITS),
            Err(TepstError::InvalidDocument { .. })
        ));
        assert!(matches!(
            ImageData::from_file(&dir, LIMITS),
            Err(TepstError::InvalidDocument { .. })
        ));
        assert!(matches!(
            ImageData::from_file(&dir.join("missing.png"), LIMITS),
            Err(TepstError::Io { .. })
        ));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_images_over_the_limit() {
        let dir = temp_dir("limit");
        let path = dir.join("a.png");
        fs::write(&path, PNG).unwrap();
        let exact = Limits {
            entry: PNG.len() as u64,
            total: PNG.len() as u64,
        };
        let short = Limits {
            entry: PNG.len() as u64 - 1,
            ..exact
        };
        assert!(ImageData::from_file(&path, exact).is_ok());
        assert!(ImageData::from_bytes(PNG, exact).is_ok());
        for error in [
            ImageData::from_file(&path, short).unwrap_err(),
            ImageData::from_bytes(PNG, short).unwrap_err(),
        ] {
            assert!(error.to_string().contains("大きすぎます"), "{error}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn media_type_index_points_to_the_media_type() {
        for (data, format) in [
            (PNG, ImageFormat::Png),
            (JPEG, ImageFormat::Jpeg),
            (GIF, ImageFormat::Gif),
            (WEBP, ImageFormat::Webp),
            (SVG, ImageFormat::Svg),
        ] {
            let image = AssetImage::from_data("assets/a", data.to_vec()).unwrap();
            assert_eq!(image.format, format);
            assert_eq!(
                IMAGE_MEDIA_TYPES[usize::from(image.media_type_index())],
                image.media_type()
            );
            assert_eq!(image.data, data);
        }
        assert_eq!(ImageFormat::ALL.len(), IMAGE_MEDIA_TYPES.len());
        let error = AssetImage::from_data("assets/a.png", b"%PDF-1.7".to_vec()).unwrap_err();
        assert!(
            matches!(error, TepstError::InvalidDocument { .. }),
            "{error}"
        );
    }
}
