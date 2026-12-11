// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#22)

//! コンパイルに必要な I/O を外から注入するためのトレイトと、その実装。
//!
//! エンジンはフォントの**バイト列を受け取るだけ**で、どこから来たかを知らない（03 §3.3）。
//! 画像などのアセットも同じく `AssetProvider` から受け取る（03 §3）。デスクトップの実装（作業ディレクトリ）は
//! `tepst-native` に、Web の実装（メモリ）はここに置く。`@preview` パッケージ（`PackageProvider`）も同じく
//! トレイト経由で受け取り、メモリ実装（[`MemoryPackageProvider`]）をここに置く（03 §3.2）。

use std::collections::HashMap;
use std::sync::{Arc, PoisonError, RwLock};

use tepst_model::TepstError;
use typst::foundations::Bytes;
use typst::syntax::package::PackageSpec;
use typst::text::{Font, FontBook};

/// フォントを供給する。
///
/// 実装はスレッドをまたいで共有できること（`Session` をバインディングから別スレッドで使うため）。
pub trait FontProvider: Send + Sync {
    /// 供給できるすべてのフォントの情報。`font` の `index` はこの一覧の位置を指す。
    fn book(&self) -> &FontBook;

    /// `book` の `index` 番目のフォント。範囲外なら `None`。
    fn font(&self, index: usize) -> Option<Font>;
}

/// 文書が参照する画像などのアセットを供給する（03 §3）。
///
/// `path` は `assets/<ファイル名>` の形（`<ファイル名>` はパスの成分 1 つ）のものだけが渡る。
/// それ以外のパスは `World` が読まずに「見つからない」にする（[`is_asset_path`]）。
/// 実装はスレッドをまたいで共有できること（`Session` をバインディングから別スレッドで使うため）。
pub trait AssetProvider: Send + Sync {
    /// `path` のアセットのバイト列。
    ///
    /// # Errors
    ///
    /// 無いときは [`TepstError::AssetNotFound`] を、読めないときは [`TepstError::Io`] などを返す。
    fn read(&self, path: &str) -> Result<Bytes, TepstError>;
}

/// `path` が、`AssetProvider` に渡すアセットのパス（`assets/<ファイル名>`）の形か。
///
/// `<ファイル名>` は空・`.`・`..` でなく、`/`・`\`・`:`・制御文字・行と段落の区切りを含まず、
/// 末尾が `.`・空白でなく、Windows の予約名（`CON`・`PRN`・`AUX`・`NUL`・`COM1`〜`COM9`・`LPT1`〜`LPT9`、
/// 拡張子付きを含む）でもないこと。
/// `tepst-convert` が図の `asset` に求める形（03 §2.6）に、Windows のドライブ付きの名前・予約名・
/// 末尾の `.` と空白を外す条件を足したもの（03 §3）。
#[must_use]
pub fn is_asset_path(path: &str) -> bool {
    path.strip_prefix("assets/").is_some_and(|name| {
        !name.is_empty()
            && name != "."
            && name != ".."
            && !name.ends_with(['.', ' '])
            && !is_windows_reserved_name(name)
            && !name.contains(['/', '\\', ':'])
            && !name
                .chars()
                .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
    })
}

/// Windows のデバイス予約名（大文字・小文字を区別せず、拡張子付きやドット前の空白付きも含む）か。
fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    let bytes = stem.as_bytes();
    match bytes.len() {
        3 => {
            stem.eq_ignore_ascii_case("CON")
                || stem.eq_ignore_ascii_case("PRN")
                || stem.eq_ignore_ascii_case("AUX")
                || stem.eq_ignore_ascii_case("NUL")
        }
        4 => {
            (bytes[..3].eq_ignore_ascii_case(b"COM") || bytes[..3].eq_ignore_ascii_case(b"LPT"))
                && matches!(bytes[3], b'1'..=b'9')
        }
        _ => false,
    }
}

/// メモリに置いたアセットを供給する `AssetProvider`（Web 版。02 §3）。
///
/// 作った後も [`MemoryAssetProvider::insert`] で足せる。アセットの無い文書には空のまま使う。
#[derive(Debug, Default)]
pub struct MemoryAssetProvider {
    assets: RwLock<HashMap<String, Bytes>>,
}

impl MemoryAssetProvider {
    /// 空で作る。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `path` にアセットを置く。同じパスがあれば置き換える。
    ///
    /// # Errors
    ///
    /// `path` がアセットのパスの形（[`is_asset_path`]）でなければ [`TepstError::Internal`] を返す
    /// （置いても読まれないので、呼び出し側の誤りとして知らせる）。
    pub fn insert(&self, path: &str, data: Bytes) -> Result<(), TepstError> {
        if !is_asset_path(path) {
            return Err(TepstError::Internal {
                message: format!("アセットのパスは assets/<ファイル名> の形にしてください: {path}"),
            });
        }
        // 書き込みの途中で panic しても表は壊れないので、poison は無視する
        self.assets
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(path.to_owned(), data);
        Ok(())
    }
}

impl AssetProvider for MemoryAssetProvider {
    fn read(&self, path: &str) -> Result<Bytes, TepstError> {
        self.assets
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(path)
            .cloned()
            .ok_or_else(|| TepstError::AssetNotFound {
                path: path.to_owned(),
            })
    }
}

/// パッケージ内のファイル一式（相対パス → バイト列）。
///
/// 複製しても中身を共有するため、キャッシュの参照コストは小さい。
#[derive(Debug, Clone, Default)]
pub struct PackageFiles {
    files: Arc<HashMap<String, Bytes>>,
}

impl PackageFiles {
    /// 空で作る。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `(相対パス, バイト列)` の集合から作る。先頭の `/` や `./` は取り除く。
    pub fn from_files(files: impl IntoIterator<Item = (String, Bytes)>) -> Self {
        let map = files
            .into_iter()
            .map(|(path, bytes)| (normalize_package_path(&path).to_owned(), bytes))
            .collect();
        Self {
            files: Arc::new(map),
        }
    }

    /// パッケージルートからの相対パス（先頭 `/` なし）のバイト列を返す。
    #[must_use]
    pub fn get(&self, path: &str) -> Option<&Bytes> {
        self.files.get(normalize_package_path(path))
    }

    /// 含まれるファイル数。
    #[must_use]
    pub fn len(&self) -> usize {
        self.files.len()
    }

    /// ファイルが 1 つも無いか。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.files.is_empty()
    }
}

fn normalize_package_path(mut path: &str) -> &str {
    loop {
        path = path.trim_start_matches('/');
        if let Some(rest) = path.strip_prefix("./") {
            path = rest;
        } else {
            return path;
        }
    }
}

/// Typst の外部パッケージ（`@preview/...` など）を供給する（03 §3.2）。
///
/// 実装はスレッドをまたいで共有できること（`Session` をバインディングから別スレッドで使うため）。
pub trait PackageProvider: Send + Sync {
    /// `spec` のパッケージを解決してファイル一式を返す。
    ///
    /// # Errors
    ///
    /// 取得や展開に失敗したときは [`TepstError::Package`] を返す。
    fn resolve(&self, spec: &PackageSpec) -> Result<PackageFiles, TepstError>;
}

/// メモリに置いたパッケージだけを供給する `PackageProvider`（テスト・Web の既定用）。
///
/// 登録されていないパッケージが要求されたときは [`TepstError::Package`] を返す。
#[derive(Debug, Default)]
pub struct MemoryPackageProvider {
    packages: RwLock<HashMap<PackageSpec, PackageFiles>>,
}

impl MemoryPackageProvider {
    /// 空で作る。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `spec` にパッケージのファイル一式を登録する。既に同じ `spec` があれば置き換える。
    pub fn insert(&self, spec: PackageSpec, files: PackageFiles) {
        self.packages
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(spec, files);
    }
}

impl PackageProvider for MemoryPackageProvider {
    fn resolve(&self, spec: &PackageSpec) -> Result<PackageFiles, TepstError> {
        self.packages
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(spec)
            .cloned()
            .ok_or_else(|| TepstError::Package {
                spec: spec.to_string(),
                message: "パッケージが見つかりません".to_owned(),
            })
    }
}

/// 経過時間を測るための時計。
///
/// `std::time::Instant` は `wasm32-unknown-unknown` で使えないので、時刻は外から注入する（02 §8 の 1）。
/// デスクトップは `tepst-native` の `SystemClock`、Web は `tepst-wasm` の `WebClock`（`performance.now()`）を使う。
pub trait Clock: Send + Sync {
    /// ある時点からの経過時間（ミリ秒）。差だけを使うので、起点はどこでもよい。単調に増えること。
    fn now_ms(&self) -> f64;
}

/// 作成時に渡されたフォントのバイト列だけを供給する `FontProvider`。
///
/// 初期リリースで使う唯一の実装（03 §3.3）。
#[derive(Debug, Clone)]
pub struct StaticFontProvider {
    book: FontBook,
    fonts: Vec<Font>,
}

impl StaticFontProvider {
    /// フォントファイルのバイト列の集合から作る。
    ///
    /// フォントコレクション（`.ttc`）はその中のすべてのフォントを登録する。
    /// フォントとして読めないバイト列は無視する。
    pub fn new(data: impl IntoIterator<Item = Bytes>) -> Self {
        let fonts: Vec<Font> = data.into_iter().flat_map(Font::iter).collect();
        let book = FontBook::from_fonts(&fonts);
        Self { book, fonts }
    }

    /// フォントファイルの中身の集合から作る（[`StaticFontProvider::new`] と同じ）。
    ///
    /// 呼び出し側（`tepst-native` など）が Typst の型に依存せずに作れるようにする。
    pub fn from_data(data: impl IntoIterator<Item = Vec<u8>>) -> Self {
        Self::new(data.into_iter().map(Bytes::new))
    }

    /// 登録されているフォントの数。
    #[must_use]
    pub fn len(&self) -> usize {
        self.fonts.len()
    }

    /// フォントが 1 つも登録されていないか。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.fonts.is_empty()
    }

    /// 文書の組版に要るフォント（[`required_font_families`]）のうち、無いファミリ（その順）。
    ///
    /// 名前の比べ方は Typst と同じく小文字にしてから比べる。
    #[must_use]
    pub fn missing_required_families(&self) -> Vec<String> {
        required_font_families()
            .into_iter()
            .filter(|name| {
                self.book
                    .select_family(&name.to_lowercase())
                    .next()
                    .is_none()
            })
            .collect()
    }
}

/// 文書の組版に要るフォントのファミリ。既定の `settings.text.font`（`tepst_model::DEFAULT_TEXT_FONTS`）と
/// 数式のフォント（`tepst_convert::MATH_FONT`）である。同梱フォントはこれをすべて持つこと（03 §3.3。#122）。
#[must_use]
pub fn required_font_families() -> Vec<String> {
    tepst_convert::referenced_fonts(&[])
}

impl FontProvider for StaticFontProvider {
    fn book(&self) -> &FontBook {
        &self.book
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.get(index).cloned()
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Typst の既定のフォント（和文フォントの無いフォントの集合の例）。
    pub(crate) fn default_fonts() -> StaticFontProvider {
        StaticFontProvider::new(typst_assets::fonts().map(Bytes::new))
    }

    /// 同梱フォント（`resources/fonts/`。03 §3.3）。デスクトップのアプリと同じフォントで組む。
    ///
    /// 読み込みは 1 つのテストのプロセスで 1 回だけ行う。ファイルの名前の順に読む（`tepst-native` の
    /// `load_fonts` と同じ順）。テストでだけ `std::fs` を使う（ライブラリの本体は WASM 互換を保つ）。
    pub(crate) fn bundled_fonts() -> StaticFontProvider {
        static FONTS: std::sync::OnceLock<StaticFontProvider> = std::sync::OnceLock::new();
        FONTS
            .get_or_init(|| {
                let dir =
                    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/fonts");
                let mut paths: Vec<_> = std::fs::read_dir(&dir)
                    .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
                    .map(|entry| entry.unwrap().path())
                    .filter(|path| {
                        path.extension()
                            .is_some_and(|extension| extension == "otf" || extension == "ttf")
                    })
                    .collect();
                paths.sort();
                StaticFontProvider::new(
                    paths
                        .iter()
                        .map(|path| Bytes::new(std::fs::read(path).unwrap())),
                )
            })
            .clone()
    }

    #[test]
    fn default_fonts_are_loaded() {
        let provider = default_fonts();
        assert!(!provider.is_empty());
        assert!(provider.book().families().count() > 0);
        assert!(provider.font(0).is_some());
        assert!(provider.font(provider.len()).is_none());
    }

    // 同梱フォントは Q-05 の 5 つのファミリを持つ（#5・#122）
    #[test]
    fn bundled_fonts_have_decided_families() {
        let provider = bundled_fonts();
        assert_eq!(provider.len(), 13);
        let families: Vec<&str> = provider.book().families().map(|(name, _)| name).collect();
        for family in [
            "XITS",
            "XITS Math",
            "Noto Serif JP",
            "Noto Sans JP",
            "DejaVu Sans Mono",
        ] {
            assert!(families.contains(&family), "{family}: {families:?}");
        }
        assert_eq!(families.len(), 5, "{families:?}");
    }

    #[test]
    fn required_families_are_default_and_math_fonts() {
        assert_eq!(
            required_font_families(),
            ["XITS", "Noto Serif JP", "XITS Math"]
        );
        assert_eq!(
            bundled_fonts().missing_required_families(),
            Vec::<String>::new()
        );
        // Typst の既定のフォントは、どれも持たない
        assert_eq!(
            default_fonts().missing_required_families(),
            required_font_families()
        );
    }

    #[test]
    fn invalid_bytes_are_ignored() {
        let provider = StaticFontProvider::new([Bytes::new(b"not a font".as_slice())]);
        assert!(provider.is_empty());
    }

    #[test]
    fn asset_paths_are_single_names_under_assets() {
        for path in [
            "assets/a.png",
            "assets/図.svg",
            "assets/.hidden",
            "assets/a b.png",
            "assets/console.png",
            "assets/COM0.png",
            "assets/LPT10.png",
        ] {
            assert!(is_asset_path(path), "{path}");
        }
        for path in [
            "a.png",
            "/assets/a.png",
            "assets/",
            "assets/.",
            "assets/..",
            "assets/sub/a.png",
            "assets/..\\a.png",
            "assets/C:a.png",
            "assets/a\n.png",
            "assets/a\u{2028}.png",
            "assets/NUL",
            "assets/nul.png",
            "assets/NUL .png",
            "assets/CON",
            "assets/CON .txt",
            "assets/Prn.svg",
            "assets/AUX",
            "assets/COM1",
            "assets/COM1 .svg",
            "assets/com9.png",
            "assets/LPT1",
            "assets/lpt9.svg",
            "assets/a.png.",
            "assets/a.png ",
            "main.typ",
        ] {
            assert!(!is_asset_path(path), "{path:?}");
        }
    }

    #[test]
    fn memory_assets_are_read_by_path() {
        let assets = MemoryAssetProvider::new();
        assert_eq!(
            assets.read("assets/a.png"),
            Err(TepstError::AssetNotFound {
                path: "assets/a.png".into()
            })
        );
        assets
            .insert("assets/a.png", Bytes::new(b"one".as_slice()))
            .unwrap();
        assets
            .insert("assets/a.png", Bytes::new(b"two".as_slice()))
            .unwrap();
        assert_eq!(assets.read("assets/a.png").unwrap().as_slice(), b"two");
        assert!(matches!(
            assets.insert("../a.png", Bytes::new(b"x".as_slice())),
            Err(TepstError::Internal { .. })
        ));
    }
}
