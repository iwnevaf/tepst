// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#22)

//! `typst::World` の実装。
//!
//! ファイルシステム・OS の時刻は使わない。フォントは `FontProvider`、画像などのアセットは `AssetProvider` から
//! 受け取り、今日の日付は呼び出し側が渡す（渡さなければ `datetime.today()` はエラーになる）。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Mutex, PoisonError};

use tepst_convert::{AssetRef, FontAvailability, referenced_fonts};

use typst::diag::{FileError, FileResult, PackageError};
use typst::foundations::{Bytes, Datetime, Duration};
use typst::syntax::package::PackageSpec;
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};

use tepst_model::TepstError;

use crate::preview_image::PreviewImageCache;
use crate::provider::{AssetProvider, FontProvider, PackageFiles, PackageProvider, is_asset_path};

/// メインのソースファイルの仮想パス。
const MAIN_PATH: &str = "main.typ";

/// Tepst の `typst::World`。
///
/// メインのソース（`main.typ`）、`AssetProvider` から読む `assets/<ファイル名>` のアセット、
/// および `PackageProvider` から読む外部パッケージを扱う。
pub(crate) struct TepstWorld {
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    fonts: Arc<dyn FontProvider>,
    assets: Arc<dyn AssetProvider>,
    packages: Arc<dyn PackageProvider>,
    /// 今回のコンパイルで読んだアセット。1 回のコンパイルの中では同じアセットを 1 度だけ読む。
    /// コンパイルの後（[`TepstWorld::clear_files`]）と次の [`TepstWorld::set_main_text`] で空にし、
    /// 画像のバイト列を持ち続けないようにする。
    files: Mutex<HashMap<FileId, FileResult<Bytes>>>,
    preview_cache: PreviewImageCache,
    preview_files: HashMap<String, Bytes>,
    /// 今回のプレビューで先に読んだ、縮小画像を供給できないアセット。
    preview_originals: HashMap<String, Bytes>,
    /// 今回のコンパイル要求で `AssetProvider` が「見つからない」と返したアセットのパス。
    missing: Mutex<BTreeSet<String>>,
    /// 今回のコンパイル要求で `AssetProvider` から読めたアセットのパス（03 §3）。
    /// [`TepstWorld::clear_files`] では消さず、次の [`TepstWorld::begin_compile`] で消す。
    used: Mutex<BTreeSet<String>>,
    /// 取得に成功したパッケージのキャッシュ（不変な `@preview` パッケージをセッション内で再利用する）。
    resolved_packages: Mutex<HashMap<PackageSpec, PackageFiles>>,
    /// パッケージ内のパース済みソースのキャッシュ（`comemo` の増分コンパイルを活かす）。
    package_sources: Mutex<HashMap<FileId, Source>>,
    /// 今回のコンパイル要求で `PackageProvider` が失敗したパッケージ（`spec` → 原因）。
    failed_packages: Mutex<BTreeMap<String, String>>,
    main: Source,
    today: Option<Datetime>,
}

impl TepstWorld {
    /// 空のメインのソースで作る。
    pub(crate) fn new(
        fonts: Arc<dyn FontProvider>,
        assets: Arc<dyn AssetProvider>,
        packages: Arc<dyn PackageProvider>,
    ) -> Self {
        let main_id = main_file_id();
        Self {
            library: LazyHash::new(Library::default()),
            book: LazyHash::new(fonts.book().clone()),
            fonts,
            assets,
            packages,
            files: Mutex::new(HashMap::new()),
            preview_cache: PreviewImageCache::default(),
            preview_files: HashMap::new(),
            preview_originals: HashMap::new(),
            missing: Mutex::new(BTreeSet::new()),
            used: Mutex::new(BTreeSet::new()),
            resolved_packages: Mutex::new(HashMap::new()),
            package_sources: Mutex::new(HashMap::new()),
            failed_packages: Mutex::new(BTreeMap::new()),
            main: Source::new(main_id, String::new()),
            today: None,
        }
    }

    /// 新しいコンパイル要求の開始時に呼び、前回の要求の記録（読めたアセット・欠けたアセット・失敗パッケージ）を消す。
    ///
    /// `Session::compile` は数式エラー分離のため 1 要求内で 2 回コンパイルすることがあるため、
    /// `set_main_text` ではなく要求の冒頭で 1 度だけリセットする。
    pub(crate) fn begin_compile(&mut self) {
        self.preview_files.clear();
        self.preview_originals.clear();
        self.missing
            .get_mut()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
        self.used
            .get_mut()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
        self.failed_packages
            .get_mut()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
    }

    /// 図のパスに対して縮小画像を用意する。縮小できなければ今回読んだ元画像を組版で使う。
    pub(crate) fn prepare_preview_images(
        &mut self,
        assets: &[AssetRef],
    ) -> BTreeMap<String, String> {
        let candidates: BTreeSet<_> = assets
            .iter()
            .map(AssetRef::as_str)
            .filter(|path| is_asset_path(path))
            .filter(|path| crate::preview_image::raster_format(path).is_some())
            .collect();
        self.preview_cache.retain(|path| candidates.contains(path));
        let mut aliases = BTreeMap::new();
        for path in candidates {
            let Ok(original) = self.assets.read(path) else {
                continue;
            };
            if let Some(svg) = self.preview_cache.get(path, &original) {
                let name = path.trim_start_matches("assets/");
                let alias = format!("tepst-preview/{name}.svg");
                self.preview_files.insert(alias.clone(), svg);
                aliases.insert(path.to_owned(), alias);
            } else {
                self.preview_originals.insert(path.to_owned(), original);
            }
        }
        aliases
    }

    /// メインのソースの内容。
    pub(crate) fn main_text(&self) -> &str {
        self.main.text()
    }

    /// メインのソースの内容を置き換える。
    ///
    /// 変わった部分だけを再パースするので、増分コンパイルが効く。
    /// コンパイルの前に呼ぶので、前回読んだアセットのバイト列キャッシュもここで空にする。
    pub(crate) fn set_main_text(&mut self, text: &str) {
        self.main.replace(text);
        self.files
            .get_mut()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
    }

    /// 今回のコンパイルで読んだアセットのバイト列を捨てる。
    ///
    /// コンパイルの後に呼び、画像のバイト列を次のコンパイルまで持ち続けないようにする。
    /// 見つからなかったアセット・失敗したパッケージの記録は、`export_pdf` が参照するため残す。
    pub(crate) fn clear_files(&mut self) {
        self.preview_files.clear();
        self.preview_originals.clear();
        self.files
            .get_mut()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
    }

    /// 保持しているアセットのキャッシュの件数（テスト用）。
    #[cfg(test)]
    pub(crate) fn cached_file_count(&self) -> usize {
        self.files
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }

    /// 前回の [`TepstWorld::begin_compile`] の後に、`AssetProvider` が「見つからない」と返したアセットのパス
    /// （名前順）。
    pub(crate) fn missing_assets(&self) -> Vec<String> {
        self.missing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .cloned()
            .collect()
    }

    /// 前回の [`TepstWorld::begin_compile`] の後に、`AssetProvider` から読めたアセットのパス（名前順・重複なし）。
    ///
    /// 1 回の要求の中で 2 回コンパイルしたとき（数式のエラーの分離）は、両方で読んだものを含む（ただし
    /// `Session::check` は、そのとき枠にした式が読むはずのものが欠けうるので、一覧を返さない）。
    /// `comemo` のキャッシュが効いたコンパイルでも、キャッシュの検証が `World::file` を呼び直すので欠けない。
    pub(crate) fn used_assets(&self) -> Vec<String> {
        self.used
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .cloned()
            .collect()
    }

    /// 前回の [`TepstWorld::begin_compile`] の後に、`PackageProvider` が失敗した最初のパッケージ
    /// （`spec` 名前順）。
    pub(crate) fn failed_package(&self) -> Option<(String, String)> {
        self.failed_packages
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .next()
            .map(|(spec, message)| (spec.clone(), message.clone()))
    }

    /// アセットを `AssetProvider` から読む。今回のコンパイルで読んだものは読み直さない。
    fn asset(&self, id: FileId) -> FileResult<Bytes> {
        let mut files = self.files.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(result) = files.get(&id) {
            return result.clone();
        }
        let path = id.vpath().get_without_slash();
        let original = self
            .preview_originals
            .get(path)
            .map_or_else(|| self.assets.read(path), |bytes| Ok(bytes.clone()));
        let result = original.map_err(|error| match error {
            TepstError::AssetNotFound { path } => {
                self.missing
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .insert(path.clone());
                FileError::NotFound(path.into())
            }
            other => FileError::Other(Some(other.to_string().into())),
        });
        if result.is_ok() {
            self.used
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .insert(path.to_owned());
        }
        files.insert(id, result.clone());
        result
    }

    /// `datetime.today()` が返す日付を設定する。`None` なら `datetime.today()` はエラーになる。
    pub(crate) fn set_today(&mut self, today: Option<Datetime>) {
        self.today = today;
    }

    /// パッケージを `PackageProvider` から解決して `id` のファイルを読む。
    ///
    /// 成功したパッケージはセッション内で保持し、失敗したパッケージは同じコンパイル要求中だけ記憶して
    /// 再試行（再タイムアウトなど）を防ぐ。
    fn package_file(&self, spec: &PackageSpec, id: FileId) -> FileResult<Bytes> {
        let files = if let Some(cached) = self
            .resolved_packages
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(spec)
            .cloned()
        {
            cached
        } else {
            let key = spec.to_string();
            if let Some(message) = self
                .failed_packages
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(&key)
                .cloned()
            {
                return Err(FileError::Package(PackageError::Other(Some(
                    message.into(),
                ))));
            }
            match self.packages.resolve(spec) {
                Ok(files) => {
                    self.resolved_packages
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .insert(spec.clone(), files.clone());
                    files
                }
                Err(error) => {
                    let message = match &error {
                        TepstError::Package { message, .. } => message.clone(),
                        other => other.to_string(),
                    };
                    self.failed_packages
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .insert(key, message.clone());
                    return Err(FileError::Package(PackageError::Other(Some(
                        message.into(),
                    ))));
                }
            }
        };
        files
            .get(id.vpath().get_without_slash())
            .cloned()
            .ok_or_else(|| not_found(id))
    }

    /// パッケージ内の Typst ソースファイルを読む。取得した `Source` はセッション内で保持する。
    fn package_source(&self, spec: &PackageSpec, id: FileId) -> FileResult<Source> {
        if let Some(cached) = self
            .package_sources
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&id)
            .cloned()
        {
            return Ok(cached);
        }
        let bytes = self.package_file(spec, id)?;
        let text = std::str::from_utf8(bytes.as_slice()).map_err(|_| FileError::InvalidUtf8)?;
        let source = Source::new(id, text.to_owned());
        self.package_sources
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id, source.clone());
        Ok(source)
    }

    /// `fonts`（`settings.text.font` など）から作る文書が書きうるフォント（[`referenced_fonts`]）のうち、
    /// 和文フォントであるものと、無いもの（03 §2.9・§3.3）。
    ///
    /// フォントの名前は書かれたまま返す。名前の比べ方は Typst と同じく小文字にしてから比べる。和文フォントとは、
    /// ファミリのどれかの字形が、ひらがなの「あ」（U+3042）か漢字の「一」（U+4E00）を持つものとする。欧文
    /// フォントにも「の」などを持つものがある（XITS）ので、「の」では決めない。
    pub(crate) fn font_availability(&self, fonts: &[String]) -> FontAvailability {
        let mut availability = FontAvailability::default();
        for font in referenced_fonts(fonts) {
            let mut infos = self
                .book
                .select_family(&font.to_lowercase())
                .filter_map(|index| self.book.info(index))
                .peekable();
            if infos.peek().is_none() {
                availability.missing.insert(font);
            } else if infos
                .any(|info| info.coverage.contains(0x3042) || info.coverage.contains(0x4E00))
            {
                availability.cjk.insert(font);
            }
        }
        availability
    }
}

/// メインのソースの `FileId`。
///
/// `FileId` はプロセス全体で intern されるので、何度呼んでも同じ値になる。
fn main_file_id() -> FileId {
    // MAIN_PATH は定数で、`VirtualPath::new` が失敗する文字（`..` など）を含まない。
    // 万一失敗しても panic させず、Typst が既定で使う `Source::detached` の ID を使う。
    match VirtualPath::new(MAIN_PATH) {
        Ok(vpath) => RootedPath::new(VirtualRoot::Project, vpath).intern(),
        Err(_) => Source::detached("").id(),
    }
}

impl World for TepstWorld {
    fn library(&self) -> &LazyHash<Library> {
        &self.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &self.book
    }

    fn main(&self) -> FileId {
        self.main.id()
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main.id() {
            Ok(self.main.clone())
        } else if let VirtualRoot::Package(spec) = id.root() {
            self.package_source(spec, id)
        } else {
            Err(not_found(id))
        }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if id == self.main.id() {
            Ok(Bytes::from_string(self.main.clone()))
        } else if matches!(id.root(), VirtualRoot::Project)
            && let Some(svg) = self.preview_files.get(id.vpath().get_without_slash())
        {
            Ok(svg.clone())
        } else if is_project_asset(id) {
            self.asset(id)
        } else if let VirtualRoot::Package(spec) = id.root() {
            self.package_file(spec, id)
        } else {
            Err(not_found(id))
        }
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.font(index)
    }

    fn today(&self, _offset: Option<Duration>) -> Option<Datetime> {
        // 時差の指定は無視し、渡された日付をそのまま返す（OS の時刻・タイムゾーンを使わないため）。
        self.today
    }
}

/// `id` が、プロジェクトの `assets/<ファイル名>` を指すか（パッケージのファイルは指さない）。
fn is_project_asset(id: FileId) -> bool {
    matches!(id.root(), VirtualRoot::Project) && is_asset_path(id.vpath().get_without_slash())
}

/// メインのソース・アセット・パッケージ以外のファイルは読まない。
fn not_found(id: FileId) -> FileError {
    FileError::NotFound(id.vpath().get_without_slash().into())
}
