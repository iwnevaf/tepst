// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#116)

//! 開いた・保存した文書のファイルの管理（`docs/03_rust_engine.md` §5.1・§5.2、`docs/04_frontend.md` §2）。
//!
//! JS に渡す `FileHandle.id` は不透明なトークンにし、パスはここだけが持つ。JS から任意のパスに
//! 書けないように、覚えのないトークンは拒否する。パスを登録するのは、ダイアログでパスを選んだ
//! 呼び出し側（Tauri の command、Electron の main）だけである（iwnevaf 決定 / 2026-11-16 / 会話）。
//!
//! アセットは、文書ごとの置き場（[`AssetStore`]）の作業ディレクトリに置く。開くときに展開し、保存・名前を付けて保存では
//! 文書の置き場から書く。文書の図が指すアセットが置き場に無いときは、保存を拒否する（画像を黙って落とさない）。

use std::collections::{BTreeSet, HashMap};
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock, RwLockReadGuard};

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tepst_model::{Document, DocumentFormat, OpenedDocument, TepstError};
use tepst_render::{MAX_EDITOR_IMAGE_EDGE, PreviewImageCache};

use crate::asset_import::{AssetImage, ImageData};
use crate::asset_store::{AssetStore, AssetStoreHandle, PickedAsset, StoredAsset};
use crate::assets::WorkDirAssets;
use crate::same_name_pdf::{SameNamePdfResult, write_same_name_pdf};
#[cfg(test)]
use crate::save_package;
use crate::timestamp::now_rfc3339;
use crate::{LIMITS, collect_assets, open_package, save_package_inspecting};

/// `.tepst` の拡張子（ダイアログの絞り込みに使う）。
pub const PACKAGE_EXTENSION: &str = "tepst";

/// トークンの乱数のバイト数。
const TOKEN_BYTES: usize = 16;

/// TS の `FileHandle`（04 §2）。`id` は不透明なトークンで、パスを含まない。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileHandle {
    /// トークン。
    pub id: String,
    /// 画面に出すファイル名。
    pub name: String,
}

/// TS の `OpenedFile`（04 §2）。`OpenedDocument` の `document`・`signs` に、`handle`・`assets` を足した形で書き出す。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct OpenedFile {
    /// 開いたファイル。上書き保存の `target` に使う。
    pub handle: FileHandle,
    /// 開いた文書のアセットの置き場。組版・取り込み・保存に使う。
    pub assets: AssetStoreHandle,
    /// 開いた文書と、外部ツールの検知の結果（05 §4.3・§4.4）。
    #[serde(flatten)]
    pub opened: OpenedDocument,
}

/// トークンに結び付けたファイル。
#[derive(Debug)]
struct FileEntry {
    path: PathBuf,
    /// 上書き保存で使う置き場（このファイルから開いた・このファイルに保存した文書のもの）。
    store: Arc<AssetStore>,
    /// 登録した順の番号。同じパスのエントリが複数あるとき、新しいものを選ぶ。
    sequence: u64,
    /// 同じファイルへの保存を 1 つずつにする。開いているファイルへの名前を付けて保存で作ったトークンは、
    /// 元のトークンと共有する。
    save_lock: Arc<Mutex<()>>,
    /// このトークンが最後に開いた・保存した ZIP 全体の指紋。別トークンの保存では更新しない。
    fingerprint: Mutex<Option<[u8; 32]>>,
}

#[derive(Debug)]
struct EditorImages {
    store: String,
    max_edge: u32,
    cache: PreviewImageCache,
}

/// 開いた・保存した文書のファイルと、文書のアセットの置き場。トークンからパスと置き場を引く。
///
/// 作業ディレクトリは `root` の下に作る。[`DocumentFiles::remove_work_dirs`] か、破棄のときに `root` ごと消す。
#[derive(Debug)]
pub struct DocumentFiles {
    root: PathBuf,
    files: Mutex<HashMap<String, Arc<FileEntry>>>,
    /// 文書の置き場。ファイルのトークンとは別のトークンで引く（#486 の 1）。終了まで消さない。
    stores: Mutex<HashMap<String, Arc<AssetStore>>>,
    /// 表示用のキャッシュは、最後に要求された置き場と長辺の組に限る。
    /// 大きな元画像の読み込みとデコードが重ならないよう、縮小付きの読み出しを直列にする。
    editor_images: Mutex<Option<EditorImages>>,
    /// 開く・保存・登録を直列にし、同じパスの別トークン間でも検査と書き込みを順序付ける。
    io_lock: Mutex<()>,
    next_sequence: AtomicU64,
    /// [`DocumentFiles::remove_work_dirs`] を呼んだか（呼んだ後は開く・保存を断る）。
    ///
    /// 開く・保存は最初から最後まで読み取りのロックを持ち、`remove_work_dirs` は書き込みのロックを取る。
    /// そのため、終了の処理は進行中の操作（登録の前のものも含む）を待ってから消し、その後の操作は始まらない。
    lifecycle: RwLock<bool>,
}

impl DocumentFiles {
    /// `root` の下に作業ディレクトリを作る管理表を作る。`root` は使うときに作る。
    #[must_use]
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            files: Mutex::new(HashMap::new()),
            stores: Mutex::new(HashMap::new()),
            editor_images: Mutex::new(None),
            io_lock: Mutex::new(()),
            next_sequence: AtomicU64::new(0),
            lifecycle: RwLock::new(false),
        }
    }

    /// OS の一時ディレクトリの下に、このプロセスだけの `root` を決めて作る。
    ///
    /// # Errors
    ///
    /// 乱数を得られなかったときは [`TepstError::Internal`] を返す。
    pub fn in_temp_dir() -> Result<Self, TepstError> {
        let name = format!("tepst-work-{}", random_hex()?);
        Ok(Self::new(std::env::temp_dir().join(name)))
    }

    /// `.tepst` を開き、アセットを新しい置き場へ展開して、ファイルと置き場のトークンを結び付ける。
    ///
    /// `path` はダイアログで選んだものだけを渡す。
    ///
    /// # Errors
    ///
    /// 作業ディレクトリを作れない場合と、[`open_package`] が失敗した場合はエラーを返す。
    /// 失敗したときは、作った作業ディレクトリを消し、トークンを結び付けない。
    pub fn open(&self, path: &Path) -> Result<OpenedFile, TepstError> {
        let _running = self.begin()?;
        let _io = self.io_lock.lock().map_err(|_| lock_error())?;
        let before = file_fingerprint(path)?;
        let token = random_hex()?;
        let store_token = random_hex()?;
        let work_dir = self.create_work_dir(&store_token)?;
        let opened = open_package(path, &work_dir, DocumentFormat::Package).and_then(|opened| {
            if file_fingerprint(path)? != before {
                return Err(changed_file_error());
            }
            let at_open: BTreeSet<String> = collect_assets(&opened.asset_dir)?
                .into_iter()
                .map(|(name, _)| name)
                .collect();
            let mut missing = figure_assets(&opened.opened.document)?;
            missing.retain(|asset| !at_open.contains(asset));
            Ok((opened.opened, at_open, missing))
        });
        let (opened, at_open, missing_at_open) = match opened {
            Ok(opened) => opened,
            Err(error) => {
                let _ = fs::remove_dir_all(&work_dir);
                return Err(error);
            }
        };
        let store = AssetStore::new(work_dir, at_open, missing_at_open);
        let (assets, store) = self.register_store(store_token, store)?;
        let entry = FileEntry {
            path: path.to_path_buf(),
            store,
            sequence: 0,
            save_lock: Arc::new(Mutex::new(())),
            fingerprint: Mutex::new(Some(before)),
        };
        let handle = self.register(token, entry)?;
        Ok(OpenedFile {
            handle,
            assets,
            opened,
        })
    }

    /// 新しい文書のための、空の置き場を作る。
    ///
    /// # Errors
    ///
    /// 作業ディレクトリを作れない場合は [`TepstError::Io`]、アプリを終えた後は [`TepstError::Internal`] を返す。
    pub fn create_asset_store(&self) -> Result<AssetStoreHandle, TepstError> {
        let _running = self.begin()?;
        let token = random_hex()?;
        let store = self.create_empty_store(&token)?;
        Ok(self.register_store(token, store)?.0)
    }

    /// ダイアログで選んだ画像を置き場に取り込み、`assets/<ファイル名>` の ID を返す。
    ///
    /// 形式は中身で判定し、拡張子と合わないものは断る。同じ画像の 2 回目は同じ ID を返す。
    ///
    /// # Errors
    ///
    /// 対応していない形式・上限の超過は [`TepstError::InvalidDocument`]、読み書きの失敗は [`TepstError::Io`]、
    /// 覚えのないトークンは [`TepstError::Internal`] を返す。失敗したときは、置き場に何も残さない。
    pub fn import_image_file(&self, store: &str, path: &Path) -> Result<PickedAsset, TepstError> {
        let _running = self.begin()?;
        let store = self.store(store)?;
        let id = store.import(&ImageData::from_file(path, LIMITS)?, LIMITS)?;
        Ok(PickedAsset { id })
    }

    /// 貼り付け・ドロップされた画像のバイト列を置き場に取り込み、`assets/<ファイル名>` の ID を返す。
    ///
    /// # Errors
    ///
    /// [`DocumentFiles::import_image_file`] と同じ（拡張子は見ない）。
    pub fn import_image_bytes(&self, store: &str, data: &[u8]) -> Result<PickedAsset, TepstError> {
        let _running = self.begin()?;
        let store = self.store(store)?;
        let id = store.import(&ImageData::from_bytes(data, LIMITS)?, LIMITS)?;
        Ok(PickedAsset { id })
    }

    /// 置き場を確かめる。ダイアログを出す前に呼び、覚えのない置き場でダイアログを出さないようにする。
    ///
    /// # Errors
    ///
    /// 覚えのない置き場と、アプリを終えた後は [`TepstError::Internal`] を返す。
    pub fn check_store(&self, store: &str) -> Result<(), TepstError> {
        let _running = self.begin()?;
        self.store(store).map(|_| ())
    }

    /// 置き場の、開いたときからあり今もあるアセットを、容量と「保存で書かない」の印と一緒に返す（#503）。
    ///
    /// # Errors
    ///
    /// 覚えのない置き場と、アプリを終えた後は [`TepstError::Internal`]、置き場を読めないときは [`TepstError::Io`] を返す。
    pub fn list_assets(&self, store: &str) -> Result<Vec<StoredAsset>, TepstError> {
        let _running = self.begin()?;
        self.store(store)?.list()
    }

    /// 置き場のアセットに「保存で書かない」の印を付ける（`excluded` が `true`）・外す（#503）。
    ///
    /// 印は次の保存から効き、置き場の実体は終了まで残す。図が参照するアセットは、印があっても書く。
    ///
    /// # Errors
    ///
    /// 覚えのない置き場、アプリを終えた後、`assets/` で始まらない ID、開いたときからのアセットでないものへの印は
    /// [`TepstError::Internal`] を返し、どの印も変えない。
    pub fn set_assets_excluded(
        &self,
        store: &str,
        ids: &[String],
        excluded: bool,
    ) -> Result<(), TepstError> {
        let _running = self.begin()?;
        self.store(store)?.set_excluded(ids, excluded)
    }

    /// トークンのファイルに上書き保存する。`meta.updatedAt` は今の時刻にする。
    ///
    /// `store` は文書の置き場。トークンのファイルの置き場と違えば、別の文書を書くことになるので断る。
    ///
    /// # Errors
    ///
    /// 覚えのないトークンと、ファイルの置き場でない `store` は [`TepstError::Internal`]。図が指すアセット
    /// （開いたときから無かったものを除く）か、開いたときからのアセットが置き場に無い場合は [`TepstError::Io`] で、
    /// 元のファイルを変えない。
    /// 保存に失敗した場合は [`save_package`](crate::save_package) のエラーを返す。書いた内容の指紋を取れない場合も
    /// [`TepstError::Io`] で、元のファイルを変えない。
    pub fn save(
        &self,
        token: &str,
        document: Document,
        store: &str,
    ) -> Result<FileHandle, TepstError> {
        let _running = self.begin()?;
        let _io = self.io_lock.lock().map_err(|_| lock_error())?;
        let entry = self
            .lock()?
            .get(token)
            .cloned()
            .ok_or_else(|| TepstError::Internal {
                message: "覚えのないファイルには保存できません".to_owned(),
            })?;
        if !Arc::ptr_eq(&self.store(store)?, &entry.store) {
            return Err(TepstError::Internal {
                message: "別の文書の画像の置き場では、上書きできません".to_owned(),
            });
        }
        save_entry(&entry, document)?;
        Ok(handle(token.to_owned(), &entry.path))
    }

    /// ダイアログで選んだファイルに保存する。`meta.updatedAt` は今の時刻にする。
    ///
    /// `store` は保存する文書の置き場で、その画像をどのファイルへも運ぶ。新しいトークンを返し、以後はその
    /// トークンと同じ置き場で上書きする。保存先が登録済みのファイルと同じ（開いているファイルを選んだ）なら、
    /// 保存のロックと、いちばん新しいトークンの指紋を引き継ぐ。「開いたときから欠けていた画像」の許しは
    /// 置き場のものなので、保存先の文書の許しを使うことはない。
    ///
    /// # Errors
    ///
    /// 覚えのない置き場は [`TepstError::Internal`]。図が指すアセット（開いたときから無かったものを除く）か、
    /// 開いたときからのアセットが置き場に無い場合は [`TepstError::Io`] で、保存先を変えない。
    /// [`save_package`](crate::save_package) が失敗した場合と、書いた内容の指紋を取れない場合もエラーを返す。
    /// 失敗したときは、新しいトークンを結び付けない。
    pub fn save_as(
        &self,
        path: &Path,
        document: Document,
        store: &str,
    ) -> Result<FileHandle, TepstError> {
        let _running = self.begin()?;
        let _io = self.io_lock.lock().map_err(|_| lock_error())?;
        let existing = self.find_by_path(path)?;
        let store = self.store(store)?;
        let entry = match existing {
            // 既存のトークンを返すと、保存先の文書の置き場（と欠けの許し）で上書きすることになるので、
            // 新しいトークンにする
            Some(existing) => FileEntry {
                path: existing.path.clone(),
                store,
                sequence: 0,
                save_lock: Arc::clone(&existing.save_lock),
                fingerprint: Mutex::new(*existing.fingerprint.lock().map_err(|_| lock_error())?),
            },
            None => FileEntry {
                path: path.to_path_buf(),
                store,
                sequence: 0,
                save_lock: Arc::new(Mutex::new(())),
                fingerprint: Mutex::new(None),
            },
        };
        let token = random_hex()?;
        save_entry(&entry, document)?;
        self.register(token, entry)
    }

    /// 置き場から読む `AssetProvider` を返す（03 §3・§5）。取り込んだ画像は、次に読むときから見える。
    ///
    /// エンジンのセッションを開くとき（`EngineInit.assets`）に使う。
    ///
    /// # Errors
    ///
    /// 覚えのないトークンと、アプリを終えた後は [`TepstError::Internal`] を返す。
    pub fn store_assets(&self, store: &str) -> Result<WorkDirAssets, TepstError> {
        let _running = self.begin()?;
        Ok(WorkDirAssets::new(self.store(store)?.asset_dir()))
    }

    /// 置き場の画像を、エディタに表示するために読む（#490。03 §5.1）。
    ///
    /// `id` は図が指す `assets/<ファイル名>` で、置き場の `assets/` の直下の通常のファイルだけを読む
    /// （[`WorkDirAssets`] の検査。シンボリックリンク・予約名・サブディレクトリ・`..` を拒否する）。
    /// 形式は中身で判定し、拡張子は見ない。
    ///
    /// # Errors
    ///
    /// 覚えのない置き場（ファイルのトークンを含む）と、アプリを終えた後は [`TepstError::Internal`]、
    /// 見つからない・読めない `id` は [`TepstError::AssetNotFound`]、表示できる形式でないものは
    /// [`TepstError::InvalidDocument`]、読み込みの失敗は [`TepstError::Io`] を返す。
    pub fn read_asset(&self, store: &str, id: &str) -> Result<AssetImage, TepstError> {
        let _running = self.begin()?;
        let assets = WorkDirAssets::new(self.store(store)?.asset_dir());
        AssetImage::from_data(id, assets.read_bytes(id)?)
    }

    /// エディタ用の縮小画像を読む。縮小できない場合は元画像を返す。
    ///
    /// # Errors
    ///
    /// 元画像を読めない場合は [`Self::read_asset`] と同じエラーを返す。長辺が範囲外なら
    /// [`TepstError::Internal`] を返す。
    pub fn read_editor_asset(
        &self,
        store: &str,
        id: &str,
        max_edge: u32,
    ) -> Result<AssetImage, TepstError> {
        if !(1..=MAX_EDITOR_IMAGE_EDGE).contains(&max_edge) {
            return Err(TepstError::Internal {
                message: "表示用画像の長辺が範囲外です".to_owned(),
            });
        }
        let _running = self.begin()?;
        let assets = WorkDirAssets::new(self.store(store)?.asset_dir());
        let mut images = self
            .editor_images
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if images
            .as_ref()
            .is_some_and(|active| active.store != store || active.max_edge != max_edge)
        {
            *images = None;
        }
        let active = images.get_or_insert_with(|| EditorImages {
            store: store.to_owned(),
            max_edge,
            cache: PreviewImageCache::default(),
        });
        let original = AssetImage::from_data(id, assets.read_bytes(id)?)?;
        let resized =
            active
                .cache
                .get_for_editor(id, &original.data, original.media_type(), max_edge);
        Ok(resized.map_or(original, |svg| {
            AssetImage::editor_svg(svg.as_slice().to_vec())
        }))
    }

    /// トークンのファイル（`.tepst`）と同じフォルダに、拡張子を `.pdf` に替えた名前で PDF を書く（#555。03 §5）。
    ///
    /// 同じ名前の PDF があれば、`overwrite` でない限り、その永続 ID が `data` の永続 ID と一致するときだけ上書きし、
    /// 違うか読めなければ書かずに [`SameNamePdfResult::Conflict`] を返す。一時ファイルに書いてから名前を変える。
    ///
    /// # Errors
    ///
    /// 覚えのないトークン・アプリを終えた後・`data` が永続 ID のある PDF でないときは [`TepstError::Internal`]、
    /// ほかのアプリが PDF を開いていて書けないときは [`TepstError::FileInUse`]、読み書きの失敗は [`TepstError::Io`]。
    pub fn save_same_name_pdf(
        &self,
        token: &str,
        data: &[u8],
        overwrite: bool,
    ) -> Result<SameNamePdfResult, TepstError> {
        let _running = self.begin()?;
        let _io = self.io_lock.lock().map_err(|_| lock_error())?;
        let path = self
            .lock()?
            .get(token)
            .map(|entry| entry.path.clone())
            .ok_or_else(|| TepstError::Internal {
                message: "覚えのないファイルの隣には、PDF を書けません".to_owned(),
            })?;
        write_same_name_pdf(&path, data, overwrite)
    }

    /// トークンに結び付いたファイルのパスを返す（最近使ったファイルの記録用。JS には渡さない）。
    ///
    /// # Errors
    ///
    /// 覚えのないトークンと、アプリを終えた後は [`TepstError::Internal`] を返す。
    pub fn path_for_token(&self, token: &str) -> Result<PathBuf, TepstError> {
        let _running = self.begin()?;
        let entry = self
            .lock()?
            .get(token)
            .cloned()
            .ok_or_else(|| TepstError::Internal {
                message: "覚えのないファイルです".to_owned(),
            })?;
        Ok(entry.path.clone())
    }

    /// すべての作業ディレクトリを消し、トークンを忘れる。アプリを終えるときに呼ぶ。
    ///
    /// 実行中の開く・保存があれば、終わるまで待ってから消す。その後の開く・保存は `INTERNAL` で断る。
    pub fn remove_work_dirs(&self) {
        // 終了の処理なので、ロックが poison していても消す
        let mut closed = self
            .lifecycle
            .write()
            .unwrap_or_else(PoisonError::into_inner);
        *closed = true;
        match self.files.lock() {
            Ok(mut files) => files.clear(),
            Err(poisoned) => poisoned.into_inner().clear(),
        }
        self.stores
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
        *self
            .editor_images
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
        let _ = fs::remove_dir_all(&self.root);
    }

    /// 開く・保存を始める。終了の処理の後なら断る。返したロックを操作の終わりまで持つ。
    fn begin(&self) -> Result<RwLockReadGuard<'_, bool>, TepstError> {
        let closed = self.lifecycle.read().map_err(|_| TepstError::Internal {
            message: "ファイルの管理表のロックに失敗しました".to_owned(),
        })?;
        if *closed {
            return Err(TepstError::Internal {
                message: "アプリを終えているので、ファイルを開く・保存することはできません"
                    .to_owned(),
            });
        }
        Ok(closed)
    }

    /// 保存先と同じファイルを指す、いちばん新しく登録したエントリを探す。
    fn find_by_path(&self, path: &Path) -> Result<Option<Arc<FileEntry>>, TepstError> {
        // 新しいファイルなら正規化できず、どれとも同じにならない
        let Ok(target) = fs::canonicalize(path) else {
            return Ok(None);
        };
        let files = self.lock()?;
        Ok(files
            .values()
            .filter(|entry| fs::canonicalize(&entry.path).is_ok_and(|existing| existing == target))
            .max_by_key(|entry| entry.sequence)
            .map(Arc::clone))
    }

    fn lock(&self) -> Result<MutexGuard<'_, HashMap<String, Arc<FileEntry>>>, TepstError> {
        self.files.lock().map_err(|_| TepstError::Internal {
            message: "ファイルの管理表のロックに失敗しました".to_owned(),
        })
    }

    /// 置き場をトークンから引く。
    fn store(&self, token: &str) -> Result<Arc<AssetStore>, TepstError> {
        self.stores
            .lock()
            .map_err(|_| lock_error())?
            .get(token)
            .cloned()
            .ok_or_else(|| TepstError::Internal {
                message: "覚えのない画像の置き場です".to_owned(),
            })
    }

    /// 空の置き場を作る（登録はしない）。失敗したときは作業ディレクトリを残さない。
    fn create_empty_store(&self, token: &str) -> Result<AssetStore, TepstError> {
        let work_dir = self.create_work_dir(token)?;
        let store = AssetStore::new(work_dir, BTreeSet::new(), BTreeSet::new());
        if let Err(error) = fs::create_dir(store.asset_dir()) {
            let _ = fs::remove_dir_all(&store.work_dir);
            return Err(TepstError::Io {
                message: format!("作業ディレクトリを作れません: {error}"),
            });
        }
        Ok(store)
    }

    /// 置き場を登録する。失敗したときは作業ディレクトリを消す。
    fn register_store(
        &self,
        token: String,
        store: AssetStore,
    ) -> Result<(AssetStoreHandle, Arc<AssetStore>), TepstError> {
        let store = Arc::new(store);
        let Ok(mut stores) = self.stores.lock() else {
            let _ = fs::remove_dir_all(&store.work_dir);
            return Err(lock_error());
        };
        stores.insert(token.clone(), Arc::clone(&store));
        Ok((AssetStoreHandle { id: token }, store))
    }

    /// 作業ディレクトリを作る。エラーの文面には作業ディレクトリのパスを入れない（renderer に届くため）。
    fn create_work_dir(&self, token: &str) -> Result<PathBuf, TepstError> {
        let work_dir_error = |error: std::io::Error| TepstError::Io {
            message: format!("作業ディレクトリを作れません: {error}"),
        };
        create_private_dir_all(&self.root).map_err(work_dir_error)?;
        let work_dir = self.root.join(token);
        // 既にあれば失敗させ、別のファイルの作業ディレクトリと混ぜない
        fs::create_dir(&work_dir).map_err(work_dir_error)?;
        Ok(work_dir)
    }

    /// ファイルのトークンを結び付ける。
    fn register(&self, token: String, mut entry: FileEntry) -> Result<FileHandle, TepstError> {
        let handle = handle(token.clone(), &entry.path);
        entry.sequence = self.next_sequence.fetch_add(1, Ordering::Relaxed);
        self.lock()?.insert(token, Arc::new(entry));
        Ok(handle)
    }
}

impl Drop for DocumentFiles {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// Unix では、他のユーザーから読めないよう 0700 で作る（作業ディレクトリには文書の画像が入る）。
fn create_private_dir_all(path: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn lock_error() -> TepstError {
    TepstError::Internal {
        message: "ファイルの管理表のロックに失敗しました".to_owned(),
    }
}

fn changed_file_error() -> TepstError {
    TepstError::Io {
        message: "開いた後にファイルが変更されたため、上書きせずに保存を止めました。もう一度開くか、別のファイルに保存してください".to_owned(),
    }
}

/// ZIP 全体を読み、同じサイズ・時刻の変更も見つける。
pub(crate) fn file_fingerprint(path: &Path) -> Result<[u8; 32], TepstError> {
    let mut file = File::open(path).map_err(|error| TepstError::Io {
        message: format!("ファイルの状態を確認できません: {error}"),
    })?;
    let mut digest = Sha256::new();
    let mut buffer = [0_u8; 8192];
    loop {
        let count = file.read(&mut buffer).map_err(|error| TepstError::Io {
            message: format!("ファイルの状態を確認できません: {error}"),
        })?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(digest.finalize().into())
}

fn save_entry(entry: &FileEntry, mut document: Document) -> Result<(), TepstError> {
    let _guard = entry.save_lock.lock().map_err(|_| TepstError::Internal {
        message: "保存のロックに失敗しました".to_owned(),
    })?;
    let mut expected = entry.fingerprint.lock().map_err(|_| lock_error())?;
    if let Some(value) = *expected
        && file_fingerprint(&entry.path)? != value
    {
        return Err(changed_file_error());
    }
    let assets = entry.store.assets_to_save(&figure_assets(&document)?)?;
    document.meta.updated_at = Some(now_rfc3339());
    // 保存後の指紋は、置き換える前の一時ファイル（自分が書いたもの）から取る。置き換えた後に保存先を読み直すと、
    // 読めなかったときに「保存は済んだのに失敗と報告し、以後の上書きを拒否し続ける」ことになり、
    // 置き換えの直後の外部変更を新しい基準に採ってしまう（#257）
    let fingerprint = save_package_inspecting(
        &entry.path,
        &document,
        &assets,
        DocumentFormat::Package,
        |temporary| {
            file_fingerprint(temporary).map_err(|error| TepstError::Io {
                message: format!("保存した内容を確認できなかったので、保存しませんでした: {error}"),
            })
        },
    )?;
    *expected = Some(fingerprint);
    Ok(())
}

/// 文書の図（`figure`）が指すアセットを集める。
///
/// `assets/<ファイル名>` の形でない `asset` は、`tepst-convert` が「未対応ノード」の枠にする（03 §2.6）もので、
/// 実体を持てないので見ない。
fn figure_assets(document: &Document) -> Result<BTreeSet<String>, TepstError> {
    let value = serde_json::to_value(document).map_err(|error| TepstError::Internal {
        message: error.to_string(),
    })?;
    let mut assets = Vec::new();
    collect_figure_assets(&value, &mut assets);
    Ok(assets
        .into_iter()
        .filter(|asset| asset_file_name(asset).is_some())
        .map(str::to_owned)
        .collect())
}

/// `assets/<ファイル名>` の `<ファイル名>`。ファイル名がパスの普通の成分 1 つでなければ `None`。
///
/// Windows のドライブ付きの名前（`C:x.png`）など、`Path::join` で作業ディレクトリの外を指すものも外す。
fn asset_file_name(asset: &str) -> Option<&str> {
    let name = asset.strip_prefix("assets/")?;
    // tepst-convert の is_valid_asset_path と同じく、制御文字と行・段落区切りを含む名前は画像にならない
    if name.contains(['/', '\\', ':'])
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
    {
        return None;
    }
    let mut components = Path::new(name).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Some(name),
        _ => None,
    }
}

/// JSON をたどり、`type` が `figure` のオブジェクトの `asset` を集める（入れ子のブロックも含む）。
fn collect_figure_assets<'a>(value: &'a Value, assets: &mut Vec<&'a str>) {
    match value {
        Value::Object(object) => {
            if object.get("type").and_then(Value::as_str) == Some("figure")
                && let Some(asset) = object.get("asset").and_then(Value::as_str)
            {
                assets.push(asset);
            }
            for child in object.values() {
                collect_figure_assets(child, assets);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_figure_assets(item, assets);
            }
        }
        _ => {}
    }
}

fn handle(token: String, path: &Path) -> FileHandle {
    FileHandle {
        id: token,
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
    }
}

/// 推測できないトークン（乱数 128 ビットの 16 進）を作る。
pub(crate) fn random_hex() -> Result<String, TepstError> {
    let mut bytes = [0_u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| TepstError::Internal {
        message: format!("乱数を得られませんでした: {error}"),
    })?;
    let mut hex = String::with_capacity(TOKEN_BYTES * 2);
    for byte in bytes {
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

/// 名前を付けて保存するときに、ダイアログに出すファイル名。文書の題名から作り、無ければ `document.tepst`。
///
/// Windows・Linux のファイル名に使えない文字と制御文字は `_` にし、前後の空白と末尾の `.` を除く。
#[must_use]
pub fn suggested_file_name(document: &Document) -> String {
    let sanitized: String = document
        .meta
        .title
        .chars()
        .map(|character| {
            if character.is_control() || r#"<>:"/\|?*"#.contains(character) {
                '_'
            } else {
                character
            }
        })
        .collect();
    let stem = sanitized.trim().trim_end_matches('.').trim_end();
    let stem = if stem.is_empty() { "document" } else { stem };
    format!("{stem}.{PACKAGE_EXTENSION}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::marked_document_json;

    use tepst_model::{CanonicalMatch, load};

    fn temp_dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "tepst-native-documents-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn document() -> Document {
        load(&marked_document_json()).unwrap()
    }

    /// 新しい文書の置き場。
    fn new_store(files: &DocumentFiles) -> String {
        files.create_asset_store().unwrap().id
    }

    #[test]
    fn saves_as_opens_and_overwrites_with_the_token() {
        let dir = temp_dir("round-trip");
        let files = DocumentFiles::new(dir.join("work"));
        let path = dir.join("a.tepst");

        let saved = files
            .save_as(&path, document(), &new_store(&files))
            .unwrap();
        assert_eq!(saved.name, "a.tepst");
        assert_eq!(saved.id.len(), TOKEN_BYTES * 2);
        assert!(!saved.id.contains("a.tepst"));

        let opened = files.open(&path).unwrap();
        assert_ne!(opened.handle.id, saved.id);
        assert_eq!(opened.handle.name, "a.tepst");
        assert!(!opened.opened.signs.detected);
        assert_eq!(opened.opened.signs.canonical, CanonicalMatch::Matched);
        // 保存の時刻が入る
        let updated_at = opened.opened.document.meta.updated_at.clone().unwrap();
        assert_eq!(updated_at.len(), 20);
        let mut expected = document();
        expected.meta.updated_at = Some(updated_at);
        assert_eq!(opened.opened.document, expected);

        let mut changed = opened.opened.document.clone();
        changed.meta.title = "変えた".to_owned();
        let overwritten = files
            .save(&opened.handle.id, changed, &opened.assets.id)
            .unwrap();
        assert_eq!(overwritten, opened.handle);
        let reopened = files.open(&path).unwrap();
        assert_eq!(reopened.opened.document.meta.title, "変えた");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn keeps_assets_of_the_opened_file_on_save() {
        let dir = temp_dir("assets");
        let source_assets = dir.join("source-assets");
        fs::create_dir_all(&source_assets).unwrap();
        fs::write(source_assets.join("image.png"), b"image").unwrap();
        let path = dir.join("a.tepst");
        save_package(&path, &document(), &source_assets, DocumentFormat::Package).unwrap();

        let files = DocumentFiles::new(dir.join("work"));
        let opened = files.open(&path).unwrap();
        files
            .save(&opened.handle.id, opened.opened.document, &opened.assets.id)
            .unwrap();

        let check = DocumentFiles::new(dir.join("check"));
        check.open(&path).unwrap();
        let work_dirs: Vec<_> = fs::read_dir(dir.join("check"))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        assert_eq!(work_dirs.len(), 1);
        assert_eq!(
            fs::read(work_dirs[0].join("assets/image.png")).unwrap(),
            b"image"
        );
        fs::remove_dir_all(dir).unwrap();
    }

    /// `document()` の本文の末尾に、`asset` を指す図を足した文書。
    fn document_with_figure(asset: &str) -> Document {
        let mut value: Value = serde_json::from_str(&marked_document_json()).unwrap();
        value["body"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "type": "figure",
                "id": "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b93",
                "asset": asset,
                "caption": []
            }));
        load(&value.to_string()).unwrap()
    }

    /// `assets/a.png` とそれを指す図を含む `.tepst` を作る。
    fn package_with_image(dir: &Path) -> PathBuf {
        let source_assets = dir.join("source-assets");
        fs::create_dir_all(&source_assets).unwrap();
        fs::write(source_assets.join("a.png"), b"image").unwrap();
        let path = dir.join("a.tepst");
        save_package(
            &path,
            &document_with_figure("assets/a.png"),
            &source_assets,
            DocumentFormat::Package,
        )
        .unwrap();
        path
    }

    /// パッケージを別の管理表で開き、展開した `assets/a.png` を返す。
    fn read_image(dir: &Path, path: &Path) -> Option<Vec<u8>> {
        let check_root = dir.join(format!("check-{}", random_hex().unwrap()));
        let check = DocumentFiles::new(check_root.clone());
        check.open(path).unwrap();
        let work_dir = fs::read_dir(&check_root).unwrap().next()?.unwrap().path();
        fs::read(work_dir.join("assets/a.png")).ok()
    }

    // #503: 印を付けたアセットは、上書き・名前を付けて保存で書かず、開き直しても無い。置き場には残る
    #[test]
    fn marked_assets_are_left_out_of_later_saves() {
        let dir = temp_dir("marks");
        let path = package_with_image(&dir);
        let files = DocumentFiles::new(dir.join("work"));
        let opened = files.open(&path).unwrap();
        let store = opened.assets.id.clone();
        let listed = files.list_assets(&store).unwrap();
        assert_eq!(
            listed,
            [StoredAsset {
                id: "assets/a.png".to_owned(),
                size: 5,
                excluded: false
            }]
        );
        files
            .set_assets_excluded(&store, &["assets/a.png".to_owned()], true)
            .unwrap();
        // 図が参照している間は書く
        files
            .save(&opened.handle.id, opened.opened.document.clone(), &store)
            .unwrap();
        assert_eq!(read_image(&dir, &path).unwrap(), b"image");
        // 図を消すと書かない。開き直しても無い
        files.save(&opened.handle.id, document(), &store).unwrap();
        assert_eq!(read_image(&dir, &path), None);
        let other = dir.join("b.tepst");
        files.save_as(&other, document(), &store).unwrap();
        assert_eq!(read_image(&dir, &other), None);
        // 置き場には残るので、Undo で図を戻せば、また書く
        assert!(files.list_assets(&store).unwrap()[0].excluded);
        files
            .save(&opened.handle.id, opened.opened.document, &store)
            .unwrap();
        assert_eq!(read_image(&dir, &path).unwrap(), b"image");
        // 覚えのない置き場（ファイルのトークンを含む）は断る
        for token in [opened.handle.id.as_str(), "unknown"] {
            assert!(matches!(
                files.list_assets(token),
                Err(TepstError::Internal { .. })
            ));
            assert!(matches!(
                files.set_assets_excluded(token, &[], true),
                Err(TepstError::Internal { .. })
            ));
        }
        files.remove_work_dirs();
        assert!(files.list_assets(&store).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    // PR #251 のレビュー S1: 開いているファイルを名前を付けて保存の先に選んでも、画像を消さない
    #[test]
    fn save_as_onto_the_opened_file_keeps_its_assets() {
        let dir = temp_dir("save-as-same");
        let path = package_with_image(&dir);
        let files = DocumentFiles::new(dir.join("work"));
        let opened = files.open(&path).unwrap();

        let saved = files
            .save_as(&path, opened.opened.document.clone(), &opened.assets.id)
            .unwrap();
        // 同じファイル・同じ置き場の、新しいトークン
        assert_ne!(saved.id, opened.handle.id);
        assert_eq!(saved.name, opened.handle.name);
        assert_eq!(read_image(&dir, &path).unwrap(), b"image");
        assert!(
            files
                .save(&saved.id, opened.opened.document, &opened.assets.id)
                .is_ok()
        );
        assert_eq!(read_image(&dir, &path).unwrap(), b"image");
        fs::remove_dir_all(dir).unwrap();
    }

    // 2 回目の再レビューの S1: 開いているファイル B を名前を付けて保存の先に選んでも、B のトークンの欠けの許しを
    // A の画面に渡さない（A で図を消して B へ保存 → Undo で図を戻す → 上書き、で画像を欠いたファイルを作らない）
    #[test]
    fn save_as_onto_an_opened_file_does_not_hand_over_its_allowance() {
        let dir = temp_dir("hand-over");
        let broken = dir.join("b.tepst");
        save_package(
            &broken,
            &document_with_figure("assets/a.png"),
            &dir.join("no-assets"),
            DocumentFormat::Package,
        )
        .unwrap();
        let files = DocumentFiles::new(dir.join("work"));
        let b = files.open(&broken).unwrap();
        // B のトークンでは、開いたときから欠けていた図の上書きを許す
        assert!(
            files
                .save(&b.handle.id, b.opened.document.clone(), &b.assets.id)
                .is_ok()
        );

        // A の画面: 図の無い文書を B へ名前を付けて保存する
        let store = new_store(&files);
        let saved = files.save_as(&broken, document(), &store).unwrap();
        assert_ne!(saved.id, b.handle.id);
        let before = fs::read(&broken).unwrap();
        // Undo で図を戻して上書きすると、許しが無いので拒否する
        let error = files
            .save(&saved.id, document_with_figure("assets/a.png"), &store)
            .unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
        assert_eq!(fs::read(&broken).unwrap(), before);
        // B の古いトークンの欠けの許しは、名前を付けて保存の後も変わらない（#251 で確かめたかったこと）
        let b_entry = files.lock().unwrap().get(&b.handle.id).cloned().unwrap();
        assert!(b_entry.store.missing_at_open.contains("assets/a.png"));
        // ただし、別のトークン（A の画面）で B のファイルを書き換えたので、B の古いトークンからの上書きは
        // 外部変更の検知（PR #254）で断る。#251 の時点ではこの上書きが通る（`is_ok`）と確かめていたが、
        // PR #254 で同じパスの別トークンの保存も古いトークンにとっての変更として扱うことにしたため、期待を反転した。
        // どの理由でも通る `is_err` ではなく、指紋の不一致で断ったことを文面で確かめる（#257）
        let error = files
            .save(&b.handle.id, b.opened.document, &b.assets.id)
            .unwrap_err();
        assert_eq!(error, changed_file_error());
        assert_eq!(fs::read(&broken).unwrap(), before);
        fs::remove_dir_all(dir).unwrap();
    }

    // #257: 保存の後の基準が、書いた内容の指紋になり、続けて上書きできる。
    // 置き換えの後に保存先を読み直す実装でも同じ値になるので、「読み直さない」ことはこのテストでは確かめない
    // （置き換えの前に一時ファイルを検査することは、lib.rs の keeps_original_when_the_inspection_before_rename_fails で確かめる）
    #[test]
    fn keeps_the_fingerprint_of_what_it_wrote() {
        let dir = temp_dir("written-fingerprint");
        let files = DocumentFiles::new(dir.join("work"));
        let path = dir.join("a.tepst");
        let saved = files
            .save_as(&path, document(), &new_store(&files))
            .unwrap();
        let fingerprint = |token: &str| {
            let entry = files.lock().unwrap().get(token).cloned().unwrap();
            entry.fingerprint.lock().map(|value| *value).unwrap()
        };
        assert_eq!(
            fingerprint(&saved.id),
            Some(file_fingerprint(&path).unwrap())
        );

        let opened = files.open(&path).unwrap();
        let mut changed = opened.opened.document.clone();
        changed.meta.title = "変えた".to_owned();
        files
            .save(&opened.handle.id, changed.clone(), &opened.assets.id)
            .unwrap();
        assert_eq!(
            fingerprint(&opened.handle.id),
            Some(file_fingerprint(&path).unwrap())
        );
        // 続けて上書きできる
        files
            .save(&opened.handle.id, changed, &opened.assets.id)
            .unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn overwrite_rejects_external_changes_even_with_the_same_file_size() {
        let dir = temp_dir("external-change");
        let path = dir.join("a.tepst");
        save_package(
            &path,
            &document(),
            &dir.join("no-assets"),
            DocumentFormat::Package,
        )
        .unwrap();
        let files = DocumentFiles::new(dir.join("work"));
        let opened = files.open(&path).unwrap();
        let mut external = fs::read(&path).unwrap();
        external[20] ^= 1;
        fs::write(&path, &external).unwrap();
        let error = files
            .save(&opened.handle.id, opened.opened.document, &opened.assets.id)
            .unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
        assert_eq!(fs::read(&path).unwrap(), external);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn save_as_cannot_bypass_changed_registered_file_and_old_tokens_stay_stale() {
        let dir = temp_dir("save-as-external-change");
        let path = dir.join("a.tepst");
        save_package(
            &path,
            &document(),
            &dir.join("no-assets"),
            DocumentFormat::Package,
        )
        .unwrap();
        let files = DocumentFiles::new(dir.join("work"));
        let first = files.open(&path).unwrap();
        let second = files.open(&path).unwrap();
        let mut external = fs::read(&path).unwrap();
        external[20] ^= 1;
        fs::write(&path, &external).unwrap();
        assert!(matches!(
            files.save_as(&path, document(), &new_store(&files)),
            Err(TepstError::Io { .. })
        ));
        assert_eq!(fs::read(&path).unwrap(), external);
        // 外部の版を開き直した新しいトークンだけが、その後の保存に使える。
        fs::remove_file(&path).unwrap();
        let mut changed = document();
        changed.meta.title = "外部の変更".to_owned();
        save_package(
            &path,
            &changed,
            &dir.join("no-assets"),
            DocumentFormat::Package,
        )
        .unwrap();
        let fresh = files.open(&path).unwrap();
        files
            .save(&fresh.handle.id, fresh.opened.document, &fresh.assets.id)
            .unwrap();
        assert!(matches!(
            files.save(&first.handle.id, first.opened.document, &first.assets.id),
            Err(TepstError::Io { .. })
        ));
        assert!(matches!(
            files.save(&second.handle.id, second.opened.document, &second.assets.id),
            Err(TepstError::Io { .. })
        ));
        fs::remove_dir_all(dir).unwrap();
    }

    // S1: 上書き保存でも、図が指すアセットが無ければ保存しない
    #[test]
    fn save_rejects_figures_without_assets() {
        let dir = temp_dir("save-missing-asset");
        let path = package_with_image(&dir);
        let files = DocumentFiles::new(dir.join("work"));
        let opened = files.open(&path).unwrap();
        let mut document = opened.opened.document.clone();
        document.meta.title = "変えた".to_owned();

        assert!(
            files
                .save(
                    &opened.handle.id,
                    document_with_figure("assets/missing.png"),
                    &opened.assets.id
                )
                .is_err()
        );
        assert!(
            files
                .save(&opened.handle.id, document, &opened.assets.id)
                .is_ok()
        );
        assert_eq!(read_image(&dir, &path).unwrap(), b"image");
        fs::remove_dir_all(dir).unwrap();
    }

    // S2: 開いたファイルの作業ディレクトリが消えたら、アセット 0 個で元のファイルを置き換えない
    #[test]
    fn save_rejects_when_the_work_dir_is_gone() {
        let dir = temp_dir("work-dir-gone");
        let source_assets = dir.join("source-assets");
        fs::create_dir_all(&source_assets).unwrap();
        fs::write(source_assets.join("a.png"), b"image").unwrap();
        let path = dir.join("a.tepst");
        // 図が指していないアセットも、上書きで落とさない
        save_package(&path, &document(), &source_assets, DocumentFormat::Package).unwrap();
        let files = DocumentFiles::new(dir.join("work"));
        let opened = files.open(&path).unwrap();
        fs::remove_dir_all(dir.join("work")).unwrap();

        let error = files
            .save(&opened.handle.id, opened.opened.document, &opened.assets.id)
            .unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
        assert_eq!(read_image(&dir, &path).unwrap(), b"image");
        fs::remove_dir_all(dir).unwrap();
    }

    // 再レビューの S1: 開いたときから無かったアセットを指す図は、上書き保存を止めない。新しく欠けたものは止める
    #[test]
    fn save_allows_figures_missing_since_open() {
        let dir = temp_dir("missing-since-open");
        let path = dir.join("broken.tepst");
        save_package(
            &path,
            &document_with_figure("assets/gone.png"),
            &dir.join("no-assets"),
            DocumentFormat::Package,
        )
        .unwrap();
        let files = DocumentFiles::new(dir.join("work"));
        let opened = files.open(&path).unwrap();
        let mut document = opened.opened.document.clone();
        document.meta.title = "変えた".to_owned();

        assert!(
            files
                .save(&opened.handle.id, document, &opened.assets.id)
                .is_ok()
        );
        let error = files
            .save(
                &opened.handle.id,
                document_with_figure("assets/new.png"),
                &opened.assets.id,
            )
            .unwrap_err();
        assert!(
            error.to_string().contains("作業ディレクトリに見つからない"),
            "{error}"
        );
        let reopened = files.open(&path).unwrap();
        assert_eq!(reopened.opened.document.meta.title, "変えた");
        fs::remove_dir_all(dir).unwrap();
    }

    // PR のレビューの S1: 終了の処理は進行中の操作を待ち、その後に作業ディレクトリやトークンを残さない
    #[test]
    fn removal_waits_for_running_operations() {
        let dir = temp_dir("removal-waits");
        let files = Arc::new(DocumentFiles::new(dir.join("work")));
        let path = dir.join("a.tepst");
        let store = new_store(&files);
        files.save_as(&path, document(), &store).unwrap();

        // 進行中の操作の代わりに、操作が持つ読み取りのロックを持つ
        let running = files.begin().unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        let remover = {
            let files = Arc::clone(&files);
            std::thread::spawn(move || {
                files.remove_work_dirs();
                sender.send(()).unwrap();
            })
        };
        assert!(
            receiver
                .recv_timeout(std::time::Duration::from_millis(200))
                .is_err(),
            "進行中の操作を待たずに消した"
        );
        assert!(dir.join("work").exists());
        drop(running);
        remover.join().unwrap();
        receiver.recv().unwrap();

        assert!(!dir.join("work").exists());
        assert!(files.open(&path).is_err());
        assert!(
            files
                .save_as(&dir.join("b.tepst"), document(), &store)
                .is_err()
        );
        assert!(!dir.join("work").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    // 再レビューの N2: 終えた後は作業ディレクトリを作り直さない
    #[test]
    fn does_not_create_work_dirs_after_removal() {
        let dir = temp_dir("after-removal");
        let files = DocumentFiles::new(dir.join("work"));
        let path = dir.join("a.tepst");
        let store = new_store(&files);
        files.save_as(&path, document(), &store).unwrap();
        files.remove_work_dirs();

        assert!(matches!(
            files.open(&path).unwrap_err(),
            TepstError::Internal { .. }
        ));
        assert!(
            files
                .save_as(&dir.join("b.tepst"), document(), &store)
                .is_err()
        );
        assert!(!dir.join("work").exists());
        assert!(!dir.join("b.tepst").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    // 再レビューの N3: 作業ディレクトリの外を指す名前は、アセットの名前として扱わない
    #[test]
    fn asset_file_names_stay_inside_the_work_dir() {
        assert_eq!(asset_file_name("assets/a.png"), Some("a.png"));
        for asset in [
            "assets/",
            "assets/.",
            "assets/..",
            "assets/C:x.png",
            "assets/C:/x.png",
            r"assets/\\server\x.png",
            "assets/sub/a.png",
            "assets/invalid\nimage.png",
            "assets/a\u{2028}.png",
            "assets/a\u{2029}.png",
            "a.png",
        ] {
            assert_eq!(asset_file_name(asset), None, "{asset}");
        }
    }

    #[test]
    fn collects_figure_assets_in_nested_blocks() {
        let value = serde_json::json!({
            "body": [
                { "type": "figure", "asset": "assets/a.png" },
                { "type": "blockquote", "children": [{ "type": "figure", "asset": "assets/b.png" }] },
                { "type": "paragraph", "asset": "assets/not-a-figure.png" }
            ]
        });
        let mut assets = Vec::new();
        collect_figure_assets(&value, &mut assets);
        assets.sort_unstable();
        assert_eq!(assets, ["assets/a.png", "assets/b.png"]);
    }

    // S3: 作業ディレクトリは他のユーザーから読めない
    #[cfg(unix)]
    #[test]
    fn work_dirs_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("private");
        let files = DocumentFiles::new(dir.join("work"));
        files
            .save_as(&dir.join("a.tepst"), document(), &new_store(&files))
            .unwrap();
        let mode = fs::metadata(dir.join("work")).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_unknown_tokens() {
        let dir = temp_dir("unknown");
        let files = DocumentFiles::new(dir.join("work"));
        let path = dir.join("a.tepst");
        let store = new_store(&files);
        files.save_as(&path, document(), &store).unwrap();
        // パスそのものや、作っていないトークンには書けない
        for token in [path.to_string_lossy().into_owned(), "0".repeat(32)] {
            let error = files.save(&token, document(), &store).unwrap_err();
            assert!(matches!(error, TepstError::Internal { .. }), "{error:?}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_open_leaves_no_work_dir_and_no_token() {
        let dir = temp_dir("failed-open");
        let files = DocumentFiles::new(dir.join("work"));
        let error = files.open(&dir.join("missing.tepst")).unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
        // 読む前の指紋を取れない場合は、作業ディレクトリ自体を作らない。
        assert!(!dir.join("work").exists());
        assert!(files.lock().unwrap().is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn remove_work_dirs_forgets_tokens() {
        let dir = temp_dir("remove");
        let files = DocumentFiles::new(dir.join("work"));
        let path = dir.join("a.tepst");
        let store = new_store(&files);
        let saved = files.save_as(&path, document(), &store).unwrap();
        files.remove_work_dirs();
        assert!(!dir.join("work").exists());
        assert!(files.save(&saved.id, document(), &store).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn drop_removes_work_dirs() {
        let dir = temp_dir("drop");
        let files = DocumentFiles::new(dir.join("work"));
        files
            .save_as(&dir.join("a.tepst"), document(), &new_store(&files))
            .unwrap();
        assert!(dir.join("work").exists());
        drop(files);
        assert!(!dir.join("work").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn serializes_opened_file_in_the_ts_shape() {
        let dir = temp_dir("shape");
        let files = DocumentFiles::new(dir.join("work"));
        let path = dir.join("a.tepst");
        files
            .save_as(&path, document(), &new_store(&files))
            .unwrap();
        let opened = files.open(&path).unwrap();
        let value = serde_json::to_value(&opened).unwrap();
        let mut keys: Vec<_> = value.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["assets", "document", "handle", "signs"]);
        assert_eq!(
            value["assets"],
            serde_json::json!({ "id": opened.assets.id })
        );
        assert_eq!(value["handle"]["name"], "a.tepst");
        assert_eq!(value["signs"]["detected"], false);
        fs::remove_dir_all(dir).unwrap();
    }

    const PNG: &[u8] = include_bytes!("../tests/images/tiny.png");
    const GIF: &[u8] = include_bytes!("../tests/images/tiny.gif");

    /// パッケージを別の管理表で開き、展開したアセットの名前と中身を返す。
    fn read_assets(dir: &Path, path: &Path) -> Vec<(String, Vec<u8>)> {
        let check = DocumentFiles::new(dir.join(format!("check-{}", random_hex().unwrap())));
        let opened = check.open(path).unwrap();
        let store = check.store(&opened.assets.id).unwrap();
        collect_assets(&store.asset_dir())
            .unwrap()
            .into_iter()
            .map(|(name, path)| (name, fs::read(path).unwrap()))
            .collect()
    }

    // #488: 新規の置き場に取り込み、名前を付けて保存し、開き直すと、同じバイト列が残る
    #[test]
    fn imported_images_survive_saving_a_new_document() {
        let dir = temp_dir("import-new");
        let files = DocumentFiles::new(dir.join("work"));
        let store = new_store(&files);
        let source = dir.join("写真.PNG");
        fs::write(&source, PNG).unwrap();
        let image = files.import_image_file(&store, &source).unwrap().id;
        assert_eq!(files.import_image_bytes(&store, PNG).unwrap().id, image);
        // 使わない画像は書かない
        let unused = files.import_image_bytes(&store, GIF).unwrap().id;

        let path = dir.join("new.tepst");
        let saved = files
            .save_as(&path, document_with_figure(&image), &store)
            .unwrap();
        assert_eq!(read_assets(&dir, &path), [(image.clone(), PNG.to_vec())]);

        // 図を消して保存した後も置き場に残り、Undo で戻して保存できる
        files.save(&saved.id, document(), &store).unwrap();
        assert_eq!(read_assets(&dir, &path), []);
        files
            .save(&saved.id, document_with_figure(&image), &store)
            .unwrap();
        assert_eq!(read_assets(&dir, &path), [(image.clone(), PNG.to_vec())]);
        // 保存した後に使い始めた画像も書く
        files
            .save(&saved.id, document_with_figure(&unused), &store)
            .unwrap();
        assert_eq!(read_assets(&dir, &path), [(unused, GIF.to_vec())]);
        let assets = files.store_assets(&store).unwrap();
        assert_eq!(
            tepst_render::AssetProvider::read(&assets, &image)
                .unwrap()
                .as_slice(),
            PNG
        );
        fs::remove_dir_all(dir).unwrap();
    }

    // #488: 開いた図のある文書を別のファイルへ保存でき、元のファイルは変わらない。
    // 図が参照しない、開いたときからの画像（サブディレクトリを含む）も落とさない
    #[test]
    fn save_as_elsewhere_carries_the_assets_of_the_store() {
        let dir = temp_dir("carry");
        let source_assets = dir.join("source-assets");
        fs::create_dir_all(source_assets.join("sub")).unwrap();
        fs::write(source_assets.join("a.png"), b"image").unwrap();
        fs::write(source_assets.join("unused.png"), b"unused").unwrap();
        fs::write(source_assets.join("sub/b.png"), b"nested").unwrap();
        let path = dir.join("a.tepst");
        save_package(
            &path,
            &document_with_figure("assets/a.png"),
            &source_assets,
            DocumentFormat::Package,
        )
        .unwrap();
        let files = DocumentFiles::new(dir.join("work"));
        let opened = files.open(&path).unwrap();
        let store = opened.assets.id;
        assert_ne!(store, opened.handle.id);
        let added = files.import_image_bytes(&store, PNG).unwrap().id;
        let before = fs::read(&path).unwrap();
        let expected = [
            ("assets/a.png".to_owned(), b"image".to_vec()),
            ("assets/sub/b.png".to_owned(), b"nested".to_vec()),
            ("assets/unused.png".to_owned(), b"unused".to_vec()),
        ];

        // 未登録の既存のファイルへも、新しいファイルへも運ぶ
        let other = dir.join("other.tepst");
        fs::write(&other, b"original").unwrap();
        for target in [&other, &dir.join("fresh.tepst")] {
            let saved = files
                .save_as(target, opened.opened.document.clone(), &store)
                .unwrap();
            assert_eq!(read_assets(&dir, target), expected);
            // 図を消しても、開いたときからの画像は残る
            files.save(&saved.id, document(), &store).unwrap();
            assert_eq!(read_assets(&dir, target), expected);
            // 足した画像は、図が参照すると書く
            files
                .save(&saved.id, document_with_figure(&added), &store)
                .unwrap();
            assert!(read_assets(&dir, target).contains(&(added.clone(), PNG.to_vec())));
        }
        assert_eq!(fs::read(&path).unwrap(), before);
        // 元のファイルへの上書きも、元のトークンで続けられる
        files
            .save(&opened.handle.id, opened.opened.document, &store)
            .unwrap();
        assert_eq!(read_assets(&dir, &path), expected);
        fs::remove_dir_all(dir).unwrap();
    }

    // #488: 開いたときの欠けの許しは置き場（文書）に付き、別の文書には移らない
    #[test]
    fn missing_allowance_stays_with_the_store() {
        let dir = temp_dir("allowance");
        let broken = dir.join("b.tepst");
        save_package(
            &broken,
            &document_with_figure("assets/a.png"),
            &dir.join("no-assets"),
            DocumentFormat::Package,
        )
        .unwrap();
        let files = DocumentFiles::new(dir.join("work"));
        let b = files.open(&broken).unwrap();
        // 壊れた参照を持つ文書は、自分の置き場でなら別のファイルへも保存できる
        assert!(
            files
                .save_as(
                    &dir.join("copy.tepst"),
                    b.opened.document.clone(),
                    &b.assets.id
                )
                .is_ok()
        );
        // 新しく欠けたものは止める
        assert!(
            files
                .save_as(
                    &dir.join("copy2.tepst"),
                    document_with_figure("assets/new.png"),
                    &b.assets.id
                )
                .is_err()
        );
        assert!(!dir.join("copy2.tepst").exists());

        // 別の文書を、許しを持つ文書のファイルへ保存しても、許しを使わない
        let store = new_store(&files);
        let before = fs::read(&broken).unwrap();
        let error = files
            .save_as(&broken, document_with_figure("assets/a.png"), &store)
            .unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
        assert_eq!(fs::read(&broken).unwrap(), before);
        // 保存した後の、新しいトークンの上書きでも使わない
        let saved = files.save_as(&broken, document(), &store).unwrap();
        let error = files
            .save(&saved.id, document_with_figure("assets/a.png"), &store)
            .unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
        fs::remove_dir_all(dir).unwrap();
    }

    // #488: A を、同じ名前で違う画像を持つ B へ保存すると、A の画像を書く（B の置き場を使わない）
    #[test]
    fn save_as_onto_another_opened_file_writes_the_assets_of_the_store() {
        let dir = temp_dir("replace-other");
        let healthy = package_with_image(&dir);
        let other = dir.join("b.tepst");
        let other_assets = dir.join("other-assets");
        fs::create_dir_all(&other_assets).unwrap();
        fs::write(other_assets.join("a.png"), b"other image").unwrap();
        save_package(
            &other,
            &document_with_figure("assets/a.png"),
            &other_assets,
            DocumentFormat::Package,
        )
        .unwrap();
        let files = DocumentFiles::new(dir.join("work"));
        let b = files.open(&other).unwrap();
        let a = files.open(&healthy).unwrap();

        files
            .save_as(&other, a.opened.document, &a.assets.id)
            .unwrap();
        assert_eq!(read_image(&dir, &other).unwrap(), b"image");
        // B の古いトークンからの上書きは、外部変更の検知で断る
        assert_eq!(
            files
                .save(&b.handle.id, b.opened.document, &b.assets.id)
                .unwrap_err(),
            changed_file_error()
        );
        fs::remove_dir_all(dir).unwrap();
    }

    // #488: 別の文書の置き場・覚えのない置き場
    #[test]
    fn rejects_the_store_of_another_document() {
        let dir = temp_dir("other-store");
        let path = package_with_image(&dir);
        let files = DocumentFiles::new(dir.join("work"));
        let opened = files.open(&path).unwrap();
        let other = new_store(&files);
        let before = fs::read(&path).unwrap();
        for store in [other.as_str(), opened.handle.id.as_str(), "unknown"] {
            let error = files
                .save(&opened.handle.id, opened.opened.document.clone(), store)
                .unwrap_err();
            assert!(matches!(error, TepstError::Internal { .. }), "{error:?}");
        }
        // 名前を付けて保存では、渡した置き場に図の画像が無ければ止める
        let target = dir.join("target.tepst");
        let save_as = |store: &str| files.save_as(&target, opened.opened.document.clone(), store);
        assert!(matches!(save_as(&other), Err(TepstError::Io { .. })));
        assert!(matches!(
            save_as("unknown"),
            Err(TepstError::Internal { .. })
        ));
        assert!(!target.exists());
        // 失敗した名前を付けて保存は、トークンを残さない
        assert_eq!(files.lock().unwrap().len(), 1);
        // 置き場は残り、失敗の後も使える
        assert!(files.import_image_bytes(&other, PNG).is_ok());
        assert!(save_as(&opened.assets.id).is_ok());
        assert!(files.check_store(&other).is_ok());
        assert_eq!(fs::read(&path).unwrap(), before);

        for error in [
            files.import_image_bytes("unknown", PNG).unwrap_err(),
            files.import_image_file("unknown", &path).unwrap_err(),
            files.store_assets("unknown").unwrap_err(),
            files.check_store("unknown").unwrap_err(),
            files.check_store(&opened.handle.id).unwrap_err(),
        ] {
            assert!(matches!(error, TepstError::Internal { .. }), "{error:?}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    // #488: 開いたときからの画像が置き場から消えたら、図が参照していなくても、どこへも保存しない
    #[test]
    fn save_rejects_when_an_unreferenced_asset_is_gone() {
        let dir = temp_dir("unreferenced-gone");
        let source_assets = dir.join("source-assets");
        fs::create_dir_all(&source_assets).unwrap();
        fs::write(source_assets.join("a.png"), b"image").unwrap();
        fs::write(source_assets.join("b.png"), b"image").unwrap();
        let path = dir.join("a.tepst");
        save_package(&path, &document(), &source_assets, DocumentFormat::Package).unwrap();
        let files = DocumentFiles::new(dir.join("work"));
        let opened = files.open(&path).unwrap();
        let store = files.store(&opened.assets.id).unwrap();
        fs::remove_file(store.asset_dir().join("b.png")).unwrap();
        let before = fs::read(&path).unwrap();

        let error = files
            .save(&opened.handle.id, document(), &opened.assets.id)
            .unwrap_err();
        assert!(error.to_string().contains("assets/b.png"), "{error}");
        assert!(!error.to_string().contains(&*dir.to_string_lossy()));
        let other = dir.join("other.tepst");
        assert!(
            files
                .save_as(&other, document(), &opened.assets.id)
                .is_err()
        );
        assert!(!other.exists());
        assert_eq!(fs::read(&path).unwrap(), before);
        // 開き直せば保存できる
        let reopened = files.open(&path).unwrap();
        assert!(
            files
                .save(&reopened.handle.id, document(), &reopened.assets.id)
                .is_ok()
        );
        fs::remove_dir_all(dir).unwrap();
    }

    // #488: 大文字と小文字だけが違う名前を指す図を、画像があるものとして書かない
    #[test]
    fn figure_names_are_compared_exactly() {
        let dir = temp_dir("exact-names");
        let files = DocumentFiles::new(dir.join("work"));
        let store = new_store(&files);
        let image = files.import_image_bytes(&store, PNG).unwrap().id;
        let upper = image.replace(".png", ".PNG");
        let path = dir.join("a.tepst");
        assert!(
            files
                .save_as(&path, document_with_figure(&upper), &store)
                .is_err()
        );
        assert!(!path.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_import_leaves_nothing_in_the_store() {
        let dir = temp_dir("failed-import");
        let files = DocumentFiles::new(dir.join("work"));
        let store = new_store(&files);
        let disguised = dir.join("a.png");
        fs::write(&disguised, GIF).unwrap();
        let large = dir.join("large.png");
        let file = File::create(&large).unwrap();
        file.set_len(LIMITS.entry + 1).unwrap();
        for error in [
            files.import_image_file(&store, &disguised).unwrap_err(),
            files.import_image_file(&store, &large).unwrap_err(),
            files.import_image_bytes(&store, b"text").unwrap_err(),
        ] {
            assert!(
                matches!(error, TepstError::InvalidDocument { .. }),
                "{error:?}"
            );
        }
        let error = files
            .import_image_file(&store, &dir.join("missing.png"))
            .unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
        let entry = files.store(&store).unwrap();
        assert_eq!(fs::read_dir(entry.asset_dir()).unwrap().count(), 0);
        assert_eq!(fs::read_dir(&entry.work_dir).unwrap().count(), 1);
        // 終了の後は、作ることも取り込むこともできない
        files.remove_work_dirs();
        for error in [
            files.create_asset_store().unwrap_err(),
            files.import_image_bytes(&store, PNG).unwrap_err(),
            files.store_assets(&store).unwrap_err(),
        ] {
            assert!(matches!(error, TepstError::Internal { .. }), "{error:?}");
        }
        assert!(!dir.join("work").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    // #490: エディタの表示のための読み出し
    #[test]
    fn reads_images_of_the_store_only() {
        let dir = temp_dir("read-asset");
        let files = DocumentFiles::new(dir.join("work"));
        let store = new_store(&files);
        let other = new_store(&files);
        let image = files.import_image_bytes(&store, PNG).unwrap().id;
        let read = files.read_asset(&store, &image).unwrap();
        assert_eq!(read.data, PNG);
        assert_eq!(read.media_type(), "image/png");

        // 形式は拡張子でなく中身で決める
        let entry = files.store(&store).unwrap();
        fs::write(entry.asset_dir().join("gif.png"), GIF).unwrap();
        assert_eq!(
            files
                .read_asset(&store, "assets/gif.png")
                .unwrap()
                .media_type(),
            "image/gif"
        );
        fs::write(entry.asset_dir().join("text.png"), b"text").unwrap();
        assert!(matches!(
            files.read_asset(&store, "assets/text.png"),
            Err(TepstError::InvalidDocument { .. })
        ));

        // 別の文書の置き場には無い。置き場の外・サブディレクトリ・予約名は読まない
        fs::create_dir_all(entry.asset_dir().join("sub")).unwrap();
        fs::write(entry.asset_dir().join("sub/b.png"), PNG).unwrap();
        fs::write(entry.work_dir.join("outside.png"), PNG).unwrap();
        for (store, id) in [
            (&other, image.as_str()),
            (&store, "assets/missing.png"),
            (&store, "assets/../outside.png"),
            (&store, "../outside.png"),
            (&store, "outside.png"),
            (&store, "assets/sub/b.png"),
            (&store, "assets/sub"),
            (&store, "assets/NUL"),
            (&store, ""),
        ] {
            assert!(
                matches!(
                    files.read_asset(store, id),
                    Err(TepstError::AssetNotFound { .. })
                ),
                "{id}"
            );
        }

        // ファイルのトークンは置き場ではない
        let saved = files
            .save_as(&dir.join("a.tepst"), document_with_figure(&image), &store)
            .unwrap();
        for token in [saved.id.as_str(), "unknown"] {
            assert!(matches!(
                files.read_asset(token, &image),
                Err(TepstError::Internal { .. })
            ));
        }
        // 開いた文書の置き場からも読める
        let opened = files.open(&dir.join("a.tepst")).unwrap();
        assert_eq!(
            files.read_asset(&opened.assets.id, &image).unwrap().data,
            PNG
        );

        // 終了の後は読まない
        files.remove_work_dirs();
        assert!(matches!(
            files.read_asset(&store, &image),
            Err(TepstError::Internal { .. })
        ));
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn does_not_read_symlinks_in_the_store() {
        let dir = temp_dir("read-asset-symlink");
        let files = DocumentFiles::new(dir.join("work"));
        let store = new_store(&files);
        let target = dir.join("secret.png");
        fs::write(&target, PNG).unwrap();
        let link = files.store(&store).unwrap().asset_dir().join("a.png");

        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &link).unwrap();

        #[cfg(windows)]
        if let Err(error) = std::os::windows::fs::symlink_file(&target, &link) {
            // 開発者モードや権限が無い Windows ではシンボリックリンクを作れないためスキップする
            if error.kind() == std::io::ErrorKind::PermissionDenied
                || error.raw_os_error() == Some(1314)
            {
                let _ = fs::remove_dir_all(&dir);
                return;
            }
            panic!("{error}");
        }

        assert!(matches!(
            files.read_asset(&store, "assets/a.png"),
            Err(TepstError::AssetNotFound { .. })
        ));
        files.remove_work_dirs();
        fs::remove_dir_all(dir).unwrap();
    }

    // #488: 許す形式を、今の Typst で組める
    #[test]
    fn typst_renders_every_supported_format() {
        let dir = temp_dir("render");
        let files = DocumentFiles::new(dir.join("work"));
        let store = new_store(&files);
        let fonts = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/fonts");
        let mut session = tepst_render::Session::new(
            Arc::new(crate::load_fonts(&fonts).unwrap()),
            Arc::new(files.store_assets(&store).unwrap()),
            Arc::new(tepst_render::MemoryPackageProvider::new()),
        );
        let mut export =
            |document: &Document| session.export_pdf(document, &tepst_model::PdfOptions::default());
        for data in [
            PNG,
            include_bytes!("../tests/images/tiny.jpg"),
            GIF,
            include_bytes!("../tests/images/tiny.webp"),
            include_bytes!("../tests/images/tiny.svg"),
        ] {
            let image = files.import_image_bytes(&store, data).unwrap().id;
            let result = export(&document_with_figure(&image));
            assert!(result.is_ok(), "{image}: {result:?}");
        }
        // 先頭だけが画像のものは取り込めるが、組版で誤りになる（上の確認が、画像を読んだ結果であることの確認）
        let broken = files.import_image_bytes(&store, &PNG[..8]).unwrap().id;
        assert!(matches!(
            export(&document_with_figure(&broken)),
            Err(TepstError::Compile { .. })
        ));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn suggests_file_names_from_the_title() {
        let mut document = document();
        for (title, expected) in [
            ("", "document.tepst"),
            ("  ", "document.tepst"),
            ("報告書", "報告書.tepst"),
            ("a/b:c?", "a_b_c_.tepst"),
            ("末尾. ", "末尾.tepst"),
            ("改\n行", "改_行.tepst"),
        ] {
            document.meta.title = title.to_owned();
            assert_eq!(suggested_file_name(&document), expected, "{title:?}");
        }
    }

    #[test]
    fn tokens_are_distinct() {
        let first = random_hex().unwrap();
        let second = random_hex().unwrap();
        assert_ne!(first, second);
        assert!(first.chars().all(|character| character.is_ascii_hexdigit()));
    }
}
