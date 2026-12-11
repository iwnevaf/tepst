// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#16)

//! Electron 版（Linux 版）のための napi-rs バインディング。
//!
//! 型変換と I/O の橋渡しだけを行い、変換・組版のロジックは書かない。
//! 公開する名前は `docs/03_rust_engine.md` §5 の表にそろえる。

mod close;

use std::panic::{self, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use napi::bindgen_prelude::{AsyncTask, Buffer};
use napi::{Env, Error, Result, Status, Task};
use napi_derive::napi;
use tepst_model::{
    CheckOptions, ErrorPayload, MathCheckRequest, MathRenderRequest, PdfOptions, PreviewOptions,
    TepstError, load_options,
};
use tepst_native::{PackageCache, SystemClock};
use tepst_render::{
    AssetProvider, MathEngine, MemoryAssetProvider, PackageProvider, Session, StaticFontProvider,
};

/// `TepstError` を JS の例外にする。
///
/// napi の例外は文字列しか持てないので、`message` に `ErrorPayload` の JSON を入れる。
/// main プロセスの `toTepstError` が `{ code, message, detail? }` に戻す。
fn to_napi_error(error: &TepstError) -> Error {
    let reason =
        serde_json::to_string(&ErrorPayload::from(error)).unwrap_or_else(|_| error.to_string());
    Error::new(Status::GenericFailure, reason)
}

fn internal_error(message: &str) -> Error {
    to_napi_error(&TepstError::Internal {
        message: message.to_owned(),
    })
}

/// 同梱フォント（03 §3.3）。main プロセスが 1 つ作り、`Engine.open`・`MathRenderer.open` に渡して共有する。
#[napi]
pub struct Fonts {
    provider: Arc<StaticFontProvider>,
}

#[napi]
impl Fonts {
    /// `dir`（アプリのリソースの同梱フォントのディレクトリ）の直下のフォントファイルを読む。
    ///
    /// # Errors
    ///
    /// 読めないときは `IO`、フォントが 1 つも無いときは `INTERNAL` の例外にする。
    #[napi(factory)]
    pub fn load(dir: String) -> Result<Self> {
        let provider =
            tepst_native::load_fonts(&PathBuf::from(dir)).map_err(|error| to_napi_error(&error))?;
        Ok(Self {
            provider: Arc::new(provider),
        })
    }
}

/// `@preview` パッケージキャッシュ（03 §3.2）。main プロセスが 1 つ作り、`Engine.open` に渡して共有する。
#[napi]
pub struct Packages {
    provider: Arc<PackageCache>,
}

#[napi]
impl Packages {
    /// `cache_dir`（アプリのキャッシュディレクトリ配下）を使うパッケージプロバイダを作る。
    #[napi(factory)]
    #[must_use]
    #[allow(clippy::needless_pass_by_value, reason = "napi の引数は値で受け取る")]
    pub fn open(cache_dir: String) -> Self {
        Self {
            provider: Arc::new(PackageCache::new(PathBuf::from(cache_dir))),
        }
    }
}

/// 閉じると `None` になるセッション。コンパイルは別スレッドで動くので共有する。
type SharedSession = Arc<Mutex<Option<Session>>>;

fn lock(session: &SharedSession) -> Result<MutexGuard<'_, Option<Session>>> {
    session
        .lock()
        .map_err(|_| internal_error("セッションのロックに失敗しました"))
}

/// コンパイルセッション。
#[napi]
pub struct Engine {
    session: SharedSession,
}

#[napi]
impl Engine {
    /// アセットの無いセッションを作る。`EngineInit.assets` が無いときに使う。
    /// `fonts` は同梱フォント（03 §3.3）、`packages` はパッケージキャッシュ（03 §3.2）。
    #[napi(factory)]
    #[must_use]
    pub fn open(fonts: &Fonts, packages: &Packages) -> Self {
        Self::with_assets(fonts, packages, Arc::new(MemoryAssetProvider::new()))
    }

    /// `files` の置き場（`AssetStoreHandle.id`）から画像を読むセッションを作る
    /// （`EngineInit.assets`。03 §3・§5.2）。`fonts` は同梱フォント、`packages` はパッケージキャッシュ。
    ///
    /// # Errors
    ///
    /// 覚えのないトークンは `INTERNAL` を投げる。
    #[napi(factory)]
    #[allow(clippy::needless_pass_by_value, reason = "napi の引数は値で受け取る")]
    pub fn open_with_assets(
        fonts: &Fonts,
        packages: &Packages,
        files: &DocumentFiles,
        store: String,
    ) -> Result<Self> {
        let assets = files
            .files
            .store_assets(&store)
            .map_err(|error| to_napi_error(&error))?;
        Ok(Self::with_assets(fonts, packages, Arc::new(assets)))
    }

    fn with_assets(fonts: &Fonts, packages: &Packages, assets: Arc<dyn AssetProvider>) -> Self {
        let mut session = Session::new(
            fonts.provider.clone(),
            assets,
            Arc::clone(&packages.provider) as Arc<dyn PackageProvider>,
        );
        session.set_clock(Arc::new(SystemClock::new()));
        Self {
            session: Arc::new(Mutex::new(Some(session))),
        }
    }

    /// 文書の JSON を変換・コンパイルして、プレビュー（`PreviewResult`）の JSON を返す。
    ///
    /// napi の値に組み立てずに JSON の文字列で返し、main プロセスで `JSON.parse` する。
    #[napi]
    #[must_use]
    pub fn preview(&self, doc_json: String, opts_json: String) -> AsyncTask<JsonTask> {
        AsyncTask::new(JsonTask {
            session: Arc::clone(&self.session),
            operation: Operation::Preview,
            doc_json,
            opts_json,
        })
    }

    /// 文書の JSON を変換・コンパイルして、`check` の結果（`CheckResult`）の JSON を返す。
    #[napi]
    #[must_use]
    pub fn check(&self, doc_json: String, opts_json: String) -> AsyncTask<JsonTask> {
        AsyncTask::new(JsonTask {
            session: Arc::clone(&self.session),
            operation: Operation::Check,
            doc_json,
            opts_json,
        })
    }

    /// 文書の JSON を変換・コンパイルして PDF のバイト列を返す。
    #[napi]
    #[must_use]
    pub fn export_pdf(&self, doc_json: String, opts_json: String) -> AsyncTask<ExportPdfTask> {
        AsyncTask::new(ExportPdfTask {
            session: Arc::clone(&self.session),
            doc_json,
            opts_json,
        })
    }

    /// セッションを破棄する。実行中のコンパイルがあれば、別スレッドで終わるのを待ってから破棄する。
    /// poison した内部状態も再利用せず破棄する。
    #[napi]
    #[must_use]
    pub fn close(&self) -> AsyncTask<CloseSessionTask> {
        AsyncTask::new(CloseSessionTask {
            session: Arc::clone(&self.session),
        })
    }
}

/// `Engine::close` を libuv のスレッドプールで実行し、main プロセスを止めずに破棄するタスク。
pub struct CloseSessionTask {
    session: SharedSession,
}

impl CloseSessionTask {
    fn discard(&self) -> Result<()> {
        catch_panic(|| {
            close::discard(&self.session);
            Ok(())
        })
    }
}

impl Task for CloseSessionTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<Self::Output> {
        self.discard()
    }

    fn resolve(&mut self, _env: Env, (): Self::Output) -> Result<Self::JsValue> {
        Ok(())
    }
}

/// 開いているセッションで `run` を実行する。
fn with_session<T>(
    session: &SharedSession,
    run: impl FnOnce(&mut Session) -> std::result::Result<T, TepstError>,
) -> Result<T> {
    let mut guard = lock(session)?;
    let session = guard
        .as_mut()
        .ok_or_else(|| internal_error("セッションは閉じられています"))?;
    run(session).map_err(|error| to_napi_error(&error))
}

/// compute は extern "C" の中で呼ばれ、panic が抜けると main プロセスごと落ちるので、エラーにする。
fn catch_panic<T>(run: impl FnOnce() -> Result<T>) -> Result<T> {
    panic::catch_unwind(AssertUnwindSafe(run))
        .unwrap_or_else(|_| Err(internal_error("コンパイル中に panic しました")))
}

/// 結果を JSON で返す操作。
#[derive(Debug, Clone, Copy)]
pub enum Operation {
    /// `Session::preview`。
    Preview,
    /// `Session::check`。
    Check,
}

/// `Engine::preview`・`Engine::check` を libuv のスレッドプールで実行するタスク。
pub struct JsonTask {
    session: SharedSession,
    operation: Operation,
    doc_json: String,
    opts_json: String,
}

impl JsonTask {
    fn run(&self) -> Result<String> {
        let to_json = |value: std::result::Result<String, serde_json::Error>| {
            value.map_err(|error| internal_error(&error.to_string()))
        };
        // 文書とオプションは、セッションのロックを取る前に読む
        let doc = tepst_model::load(&self.doc_json).map_err(|error| to_napi_error(&error))?;
        match self.operation {
            Operation::Preview => {
                let options: PreviewOptions =
                    load_options(&self.opts_json).map_err(|error| to_napi_error(&error))?;
                with_session(&self.session, |session| session.preview(&doc, &options))
                    .and_then(|result| to_json(serde_json::to_string(&result)))
            }
            Operation::Check => {
                let options: CheckOptions =
                    load_options(&self.opts_json).map_err(|error| to_napi_error(&error))?;
                with_session(&self.session, |session| session.check(&doc, &options))
                    .and_then(|result| to_json(serde_json::to_string(&result)))
            }
        }
    }
}

impl Task for JsonTask {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<Self::Output> {
        catch_panic(|| self.run())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// `Engine::export_pdf` を libuv のスレッドプールで実行するタスク。
pub struct ExportPdfTask {
    session: SharedSession,
    doc_json: String,
    opts_json: String,
}

impl ExportPdfTask {
    fn export_pdf(&self) -> Result<Vec<u8>> {
        let doc = tepst_model::load(&self.doc_json).map_err(|error| to_napi_error(&error))?;
        let options: PdfOptions =
            load_options(&self.opts_json).map_err(|error| to_napi_error(&error))?;
        with_session(&self.session, |session| session.export_pdf(&doc, &options))
    }
}

impl Task for ExportPdfTask {
    type Output = Vec<u8>;
    type JsValue = Buffer;

    fn compute(&mut self) -> Result<Self::Output> {
        catch_panic(|| self.export_pdf())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output.into())
    }
}

/// 閉じると `None` になる数式の描画のエンジン。セッションと別の `Mutex` で持つ（03 §5.2）。
type SharedMathEngine = Arc<Mutex<Option<MathEngine>>>;

/// 数式の描画（03 §3.6）。`Engine` と別のクラスにし、プレビューのコンパイル中でも描けるようにする。
#[napi]
pub struct MathRenderer {
    engine: SharedMathEngine,
}

#[napi]
impl MathRenderer {
    /// `fonts`（同梱フォント）で描く数式の描画のエンジンを作る。
    #[napi(factory)]
    #[must_use]
    pub fn open(fonts: &Fonts) -> Self {
        let engine = MathEngine::new(fonts.provider.clone());
        Self {
            engine: Arc::new(Mutex::new(Some(engine))),
        }
    }

    /// `MathRenderRequest` の JSON を描画して、`MathRenderResult` の JSON を返す。
    ///
    /// 式の誤りは例外にせず、結果の `failed` で返す。
    #[napi]
    #[must_use]
    pub fn render(&self, request_json: String) -> AsyncTask<RenderMathTask> {
        AsyncTask::new(RenderMathTask {
            engine: Arc::clone(&self.engine),
            request_json,
        })
    }

    /// エンジンを破棄する。実行中の描画があれば、終わるまで待つ。
    /// poison した内部状態も再利用せず破棄する。
    #[napi]
    pub fn close(&self) {
        close::discard(&self.engine);
    }
}

/// `MathRenderer::render` を libuv のスレッドプールで実行するタスク。
pub struct RenderMathTask {
    engine: SharedMathEngine,
    request_json: String,
}

impl RenderMathTask {
    fn run(&self) -> Result<String> {
        let request: MathRenderRequest =
            load_options(&self.request_json).map_err(|error| to_napi_error(&error))?;
        let mut guard = self
            .engine
            .lock()
            .map_err(|_| internal_error("数式の描画のロックに失敗しました"))?;
        let engine = guard
            .as_mut()
            .ok_or_else(|| internal_error("数式の描画は閉じられています"))?;
        let result = engine
            .render(&request)
            .map_err(|error| to_napi_error(&error))?;
        serde_json::to_string(&result).map_err(|error| internal_error(&error.to_string()))
    }
}

impl Task for RenderMathTask {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<Self::Output> {
        catch_panic(|| self.run())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// 実行中の Tepst エンジンの版とビルド識別子を `EngineVersion` の JSON で返す。
///
/// # Errors
///
/// JSON への直列化に失敗したときは `INTERNAL` を投げる。
#[napi]
pub fn engine_version() -> Result<String> {
    serde_json::to_string(&tepst_render::engine_version())
        .map_err(|error| internal_error(&error.to_string()))
}

/// 数式 1 つの書き方だけを検査し、結果（`MathCheckResult`）を JSON で返す（03 §2.7）。コンパイルはしない。
#[napi]
#[must_use]
pub fn check_math(request_json: String) -> AsyncTask<CheckMathTask> {
    AsyncTask::new(CheckMathTask { request_json })
}

/// `checkMath` を libuv のスレッドプールで実行するタスク。
pub struct CheckMathTask {
    request_json: String,
}

impl Task for CheckMathTask {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<Self::Output> {
        catch_panic(|| {
            let request: MathCheckRequest =
                load_options(&self.request_json).map_err(|error| to_napi_error(&error))?;
            let result =
                tepst_render::check_math(&request).map_err(|error| to_napi_error(&error))?;
            serde_json::to_string(&result).map_err(|error| internal_error(&error.to_string()))
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// ファイルの文書を開き、検知結果を JSON で返す。
#[napi]
#[must_use]
pub fn open_document(text: String, format: String) -> AsyncTask<DocumentTask> {
    AsyncTask::new(DocumentTask {
        text,
        format,
        open: true,
    })
}

/// 文書を正規形の JSON に書き出す。
#[napi]
#[must_use]
pub fn write_document(text: String, format: String) -> AsyncTask<DocumentTask> {
    AsyncTask::new(DocumentTask {
        text,
        format,
        open: false,
    })
}

/// 文書の読み書きをスレッドプールで実行する。
pub struct DocumentTask {
    text: String,
    format: String,
    open: bool,
}

impl Task for DocumentTask {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<String> {
        catch_panic(|| {
            let format = load_options(&self.format).map_err(|error| to_napi_error(&error))?;
            if self.open {
                let opened = tepst_model::open_document(
                    &self.text,
                    format,
                    &mut tepst_native::SystemIdSource,
                )
                .map_err(|error| to_napi_error(&error))?;
                serde_json::to_string(&opened).map_err(|error| internal_error(&error.to_string()))
            } else {
                let document =
                    tepst_model::load(&self.text).map_err(|error| to_napi_error(&error))?;
                tepst_model::write_canonical(&document, format)
                    .map_err(|error| to_napi_error(&error))
            }
        })
    }

    fn resolve(&mut self, _env: Env, output: String) -> Result<String> {
        Ok(output)
    }
}

/// 開いた・保存した文書のファイルと、文書のアセットの置き場（`tepst_native::DocumentFiles`。03 §5.2）。
///
/// パスを受け取るのは main プロセスだけで、渡すのは main のダイアログで選んだパスに限る。
/// renderer には不透明なトークン（`FileHandle.id`・`AssetStoreHandle.id`）だけを渡す。
#[napi]
pub struct DocumentFiles {
    files: Arc<tepst_native::DocumentFiles>,
}

#[napi]
impl DocumentFiles {
    /// OS の一時ディレクトリの下に作業ディレクトリを置く管理表を作る。
    ///
    /// # Errors
    ///
    /// 乱数を得られなかったときはエラーを返す。
    #[napi(factory)]
    pub fn create() -> Result<Self> {
        let files =
            tepst_native::DocumentFiles::in_temp_dir().map_err(|error| to_napi_error(&error))?;
        Ok(Self {
            files: Arc::new(files),
        })
    }

    /// `.tepst` を開き、`OpenedFile` の JSON を返す。
    #[napi]
    #[must_use]
    pub fn open(&self, path: String) -> AsyncTask<FilesTask> {
        AsyncTask::new(FilesTask {
            files: Arc::clone(&self.files),
            operation: FilesOperation::Open {
                path: PathBuf::from(path),
            },
        })
    }

    /// トークンのファイルに、置き場の画像と一緒に上書き保存し、`FileHandle` の JSON を返す。
    /// 覚えのないトークンと、そのファイルの文書のものでない置き場は拒否する。
    #[napi]
    #[must_use]
    pub fn save(&self, token: String, doc_json: String, store: String) -> AsyncTask<FilesTask> {
        AsyncTask::new(FilesTask {
            files: Arc::clone(&self.files),
            operation: FilesOperation::Save {
                token,
                doc_json,
                store,
            },
        })
    }

    /// 新しいファイルに、置き場の画像と一緒に保存し、新しいトークンの `FileHandle` の JSON を返す。
    #[napi]
    #[must_use]
    pub fn save_as(&self, path: String, doc_json: String, store: String) -> AsyncTask<FilesTask> {
        AsyncTask::new(FilesTask {
            files: Arc::clone(&self.files),
            operation: FilesOperation::SaveAs {
                path: PathBuf::from(path),
                doc_json,
                store,
            },
        })
    }

    /// トークンの `.tepst` と同じフォルダに、拡張子を `.pdf` に替えた名前で PDF を書き（#555）、
    /// `SameNamePdfResult` の JSON を返す。覚えのないトークンは拒否する。
    #[napi]
    #[must_use]
    pub fn save_same_name_pdf(
        &self,
        token: String,
        data: &[u8],
        overwrite: bool,
    ) -> AsyncTask<FilesTask> {
        AsyncTask::new(FilesTask {
            files: Arc::clone(&self.files),
            operation: FilesOperation::SaveSameNamePdf {
                token,
                data: data.to_vec(),
                overwrite,
            },
        })
    }

    /// 新しい文書の空の置き場を作り、`AssetStoreHandle` の JSON を返す。
    #[napi]
    #[must_use]
    pub fn create_asset_store(&self) -> AsyncTask<FilesTask> {
        AsyncTask::new(FilesTask {
            files: Arc::clone(&self.files),
            operation: FilesOperation::CreateAssetStore,
        })
    }

    /// 置き場を確かめる。main が、ダイアログを出す前に呼ぶ。
    ///
    /// # Errors
    ///
    /// 覚えのない置き場は `INTERNAL` を投げる。
    #[napi]
    #[allow(clippy::needless_pass_by_value, reason = "napi の引数は値で受け取る")]
    pub fn check_asset_store(&self, store: String) -> Result<()> {
        self.files
            .check_store(&store)
            .map_err(|error| to_napi_error(&error))
    }

    /// 画像のファイルを置き場に取り込み、`PickedAsset` の JSON を返す。
    #[napi]
    #[must_use]
    pub fn import_image_file(&self, store: String, path: String) -> AsyncTask<FilesTask> {
        AsyncTask::new(FilesTask {
            files: Arc::clone(&self.files),
            operation: FilesOperation::ImportImageFile {
                store,
                path: PathBuf::from(path),
            },
        })
    }

    /// 画像のバイト列を置き場に取り込み、`PickedAsset` の JSON を返す。
    #[napi]
    #[must_use]
    pub fn import_image_bytes(&self, store: String, data: &[u8]) -> AsyncTask<FilesTask> {
        AsyncTask::new(FilesTask {
            files: Arc::clone(&self.files),
            operation: FilesOperation::ImportImageBytes {
                store,
                data: data.to_vec(),
            },
        })
    }

    /// 置き場の、開いたときからのアセットの一覧（#503）を、`StoredAsset` の配列の JSON で返す。
    #[napi]
    #[must_use]
    pub fn list_assets(&self, store: String) -> AsyncTask<FilesTask> {
        AsyncTask::new(FilesTask {
            files: Arc::clone(&self.files),
            operation: FilesOperation::ListAssets { store },
        })
    }

    /// 置き場のアセットに「保存で書かない」の印を付ける・外す（#503）。結果は空の JSON（`null`）。
    #[napi]
    #[must_use]
    pub fn set_assets_excluded(
        &self,
        store: String,
        ids: Vec<String>,
        excluded: bool,
    ) -> AsyncTask<FilesTask> {
        AsyncTask::new(FilesTask {
            files: Arc::clone(&self.files),
            operation: FilesOperation::SetAssetsExcluded {
                store,
                ids,
                excluded,
            },
        })
    }

    /// 置き場の画像を、エディタに表示するために読む（#490）。中身と、中身で判定したメディアタイプを返す。
    #[napi]
    #[must_use]
    pub fn read_asset(
        &self,
        store: String,
        id: String,
        max_edge: Option<u32>,
    ) -> AsyncTask<ReadAssetTask> {
        AsyncTask::new(ReadAssetTask {
            files: Arc::clone(&self.files),
            store,
            id,
            max_edge,
        })
    }

    /// すべての作業ディレクトリを消し、トークンを忘れる。アプリを終えるときに呼ぶ。
    #[napi]
    pub fn remove_work_dirs(&self) {
        self.files.remove_work_dirs();
    }

    /// トークンに結び付いたファイルのパスを返す（main の最近使ったファイルの記録用。renderer には渡さない）。
    ///
    /// # Errors
    ///
    /// 覚えのないトークンは `INTERNAL` を投げる。
    #[napi]
    #[allow(clippy::needless_pass_by_value, reason = "napi の引数は値で受け取る")]
    pub fn path_for_token(&self, token: String) -> Result<String> {
        let path = self
            .files
            .path_for_token(&token)
            .map_err(|error| to_napi_error(&error))?;
        Ok(path.to_string_lossy().into_owned())
    }
}

/// アプリ設定ストア（`tepst_native::SettingsStore`。02 §7.2 の 1）。
///
/// 保存先のディレクトリは呼び出し側（main の `app.getPath('userData')` など）が渡す。
#[napi]
pub struct SettingsStore {
    store: tepst_native::SettingsStore,
}

#[napi]
impl SettingsStore {
    /// `dir` の直下に設定を保存するストアを開く。
    #[napi(factory)]
    #[must_use]
    #[allow(clippy::needless_pass_by_value, reason = "napi の引数は値で受け取る")]
    pub fn open(dir: String) -> Self {
        Self {
            store: tepst_native::SettingsStore::new(Path::new(&dir)),
        }
    }

    /// 現在の設定を JSON の文字列で返す。
    ///
    /// # Errors
    ///
    /// 読み込みに失敗したときは例外を投げる。
    #[napi]
    pub fn get(&self) -> Result<String> {
        let settings = self.store.get().map_err(|error| to_napi_error(&error))?;
        serde_json::to_string(&settings).map_err(|error| internal_error(&error.to_string()))
    }

    /// 設定の一部（`AppSettingsPatch` の JSON）を更新して保存し、更新後の設定の JSON を返す。
    ///
    /// # Errors
    ///
    /// 引数が不正なときは `INTERNAL`、読み書きに失敗したときは `IO` の例外を投げる。
    #[napi]
    #[allow(clippy::needless_pass_by_value, reason = "napi の引数は値で受け取る")]
    pub fn set(&self, patch_json: String) -> Result<String> {
        let patch: tepst_native::AppSettingsPatch =
            load_options(&patch_json).map_err(|error| to_napi_error(&error))?;
        let settings = self
            .store
            .set(&patch)
            .map_err(|error| to_napi_error(&error))?;
        serde_json::to_string(&settings).map_err(|error| internal_error(&error.to_string()))
    }
}

/// 最近使ったファイルストア（`tepst_native::RecentFilesStore`。02 §7.2 の 1）。
///
/// 保存先のディレクトリは呼び出し側（main の `app.getPath('userData')` など）が渡す。
#[napi]
pub struct RecentFilesStore {
    store: tepst_native::RecentFilesStore,
}

#[napi]
impl RecentFilesStore {
    /// `dir` の直下に最近使ったファイルを保存するストアを開く。
    #[napi(factory)]
    #[must_use]
    #[allow(clippy::needless_pass_by_value, reason = "napi の引数は値で受け取る")]
    pub fn open(dir: String) -> Self {
        Self {
            store: tepst_native::RecentFilesStore::new(Path::new(&dir)),
        }
    }

    /// 最近使ったファイルの一覧（`RecentFile[]` の JSON）を返す。
    ///
    /// # Errors
    ///
    /// 読み込みに失敗したときは例外を投げる。
    #[napi]
    pub fn list(&self) -> Result<String> {
        let entries = self.store.list().map_err(|error| to_napi_error(&error))?;
        serde_json::to_string(&entries).map_err(|error| internal_error(&error.to_string()))
    }

    /// パスを記録し、更新後の一覧（`RecentFile[]` の JSON）を返す。
    ///
    /// # Errors
    ///
    /// 読み書きに失敗したときは例外を投げる。
    #[napi]
    #[allow(clippy::needless_pass_by_value, reason = "napi の引数は値で受け取る")]
    pub fn record(&self, path: String) -> Result<String> {
        let entries = self
            .store
            .record(&PathBuf::from(path))
            .map_err(|error| to_napi_error(&error))?;
        serde_json::to_string(&entries).map_err(|error| internal_error(&error.to_string()))
    }

    /// 不透明な `id` に対応するパスを返す（main だけが使う。renderer には渡さない）。
    ///
    /// # Errors
    ///
    /// 覚えのない `id` は `INTERNAL` の例外を投げる。
    #[napi]
    #[allow(clippy::needless_pass_by_value, reason = "napi の引数は値で受け取る")]
    pub fn resolve_path(&self, id: String) -> Result<String> {
        let path = self
            .store
            .resolve_path(&id)
            .map_err(|error| to_napi_error(&error))?;
        Ok(path.to_string_lossy().into_owned())
    }
}

/// `DocumentFiles` の操作。
pub enum FilesOperation {
    /// `DocumentFiles::open`。
    Open {
        /// 開くファイル。
        path: PathBuf,
    },
    /// `DocumentFiles::save`。
    Save {
        /// 上書きするファイルのトークン。
        token: String,
        /// 保存する文書。
        doc_json: String,
        /// 文書の置き場のトークン。
        store: String,
    },
    /// `DocumentFiles::save_as`。
    SaveAs {
        /// 保存先。
        path: PathBuf,
        /// 保存する文書。
        doc_json: String,
        /// 文書の置き場のトークン。
        store: String,
    },
    /// `DocumentFiles::save_same_name_pdf`。
    SaveSameNamePdf {
        /// `.tepst` のトークン。
        token: String,
        /// 書く PDF。
        data: Vec<u8>,
        /// 確かめずに上書きするなら `true`。
        overwrite: bool,
    },
    /// `DocumentFiles::create_asset_store`。
    CreateAssetStore,
    /// `DocumentFiles::import_image_file`。
    ImportImageFile {
        /// 置き場のトークン。
        store: String,
        /// 取り込む画像。
        path: PathBuf,
    },
    /// `DocumentFiles::import_image_bytes`。
    ImportImageBytes {
        /// 置き場のトークン。
        store: String,
        /// 取り込む画像。
        data: Vec<u8>,
    },
    /// `DocumentFiles::list_assets`。
    ListAssets {
        /// 置き場のトークン。
        store: String,
    },
    /// `DocumentFiles::set_assets_excluded`。
    SetAssetsExcluded {
        /// 置き場のトークン。
        store: String,
        /// 印を付ける・外すアセットの ID。
        ids: Vec<String>,
        /// 付けるなら `true`。
        excluded: bool,
    },
}

/// `DocumentFiles` の操作を libuv のスレッドプールで実行するタスク。結果は JSON の文字列で返す。
pub struct FilesTask {
    files: Arc<tepst_native::DocumentFiles>,
    operation: FilesOperation,
}

impl FilesTask {
    fn run(&self) -> Result<String> {
        let to_json = |value: std::result::Result<String, serde_json::Error>| {
            value.map_err(|error| internal_error(&error.to_string()))
        };
        let load = |doc_json: &str| tepst_model::load(doc_json).map_err(|e| to_napi_error(&e));
        match &self.operation {
            FilesOperation::Open { path } => {
                let opened = self.files.open(path).map_err(|e| to_napi_error(&e))?;
                to_json(serde_json::to_string(&opened))
            }
            FilesOperation::Save {
                token,
                doc_json,
                store,
            } => {
                let handle = self
                    .files
                    .save(token, load(doc_json)?, store)
                    .map_err(|e| to_napi_error(&e))?;
                to_json(serde_json::to_string(&handle))
            }
            FilesOperation::SaveAs {
                path,
                doc_json,
                store,
            } => {
                let handle = self
                    .files
                    .save_as(path, load(doc_json)?, store)
                    .map_err(|e| to_napi_error(&e))?;
                to_json(serde_json::to_string(&handle))
            }
            FilesOperation::SaveSameNamePdf {
                token,
                data,
                overwrite,
            } => {
                let result = self
                    .files
                    .save_same_name_pdf(token, data, *overwrite)
                    .map_err(|e| to_napi_error(&e))?;
                to_json(serde_json::to_string(&result))
            }
            FilesOperation::CreateAssetStore => {
                let store = self
                    .files
                    .create_asset_store()
                    .map_err(|e| to_napi_error(&e))?;
                to_json(serde_json::to_string(&store))
            }
            FilesOperation::ImportImageFile { store, path } => {
                let asset = self
                    .files
                    .import_image_file(store, path)
                    .map_err(|e| to_napi_error(&e))?;
                to_json(serde_json::to_string(&asset))
            }
            FilesOperation::ImportImageBytes { store, data } => {
                let asset = self
                    .files
                    .import_image_bytes(store, data)
                    .map_err(|e| to_napi_error(&e))?;
                to_json(serde_json::to_string(&asset))
            }
            FilesOperation::ListAssets { store } => {
                let assets = self
                    .files
                    .list_assets(store)
                    .map_err(|e| to_napi_error(&e))?;
                to_json(serde_json::to_string(&assets))
            }
            FilesOperation::SetAssetsExcluded {
                store,
                ids,
                excluded,
            } => {
                self.files
                    .set_assets_excluded(store, ids, *excluded)
                    .map_err(|e| to_napi_error(&e))?;
                Ok("null".to_owned())
            }
        }
    }
}

impl Task for FilesTask {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<Self::Output> {
        catch_panic(|| self.run())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// 置き場から読んだ画像（TS の `AssetImage` に main が直す）。
#[napi(object)]
pub struct ReadAsset {
    /// 中身。
    pub data: Buffer,
    /// 中身で判定したメディアタイプ。
    pub media_type: String,
}

/// `DocumentFiles::read_asset` を libuv のスレッドプールで実行するタスク。
pub struct ReadAssetTask {
    files: Arc<tepst_native::DocumentFiles>,
    store: String,
    id: String,
    max_edge: Option<u32>,
}

impl Task for ReadAssetTask {
    type Output = tepst_native::AssetImage;
    type JsValue = ReadAsset;

    fn compute(&mut self) -> Result<Self::Output> {
        catch_panic(|| {
            let image = match self.max_edge {
                Some(max_edge) => self
                    .files
                    .read_editor_asset(&self.store, &self.id, max_edge),
                None => self.files.read_asset(&self.store, &self.id),
            };
            image.map_err(|error| to_napi_error(&error))
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        let media_type = output.media_type().to_owned();
        Ok(ReadAsset {
            data: output.data.into(),
            media_type,
        })
    }
}

/// 名前を付けて保存するときに、ダイアログに出すファイル名を文書から作る。
///
/// # Errors
///
/// 文書を読み込めないときはエラーを返す。
#[napi]
#[allow(clippy::needless_pass_by_value, reason = "napi の引数は値で受け取る")]
pub fn suggested_file_name(doc_json: String) -> Result<String> {
    let document = tepst_model::load(&doc_json).map_err(|error| to_napi_error(&error))?;
    Ok(tepst_native::suggested_file_name(&document))
}

/// バイト列をファイルに書き込む。
#[napi]
#[must_use]
pub fn write_binary(path: String, data: &[u8]) -> AsyncTask<WriteBinaryTask> {
    AsyncTask::new(WriteBinaryTask {
        path: PathBuf::from(path),
        data: data.to_vec(),
    })
}

/// `write_binary` を libuv のスレッドプールで実行するタスク。
pub struct WriteBinaryTask {
    path: PathBuf,
    data: Vec<u8>,
}

impl Task for WriteBinaryTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<Self::Output> {
        tepst_native::write_binary(&self.path, &self.data).map_err(|error| to_napi_error(&error))
    }

    fn resolve(&mut self, _env: Env, (): Self::Output) -> Result<Self::JsValue> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::{Arc, Mutex};
    use std::thread;

    use tepst_render::{MemoryAssetProvider, MemoryPackageProvider, Session, StaticFontProvider};

    use super::*;

    fn test_session() -> Session {
        let fonts_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/fonts");
        let fonts: Arc<StaticFontProvider> =
            Arc::new(tepst_native::load_fonts(&fonts_dir).unwrap());
        Session::new(
            fonts,
            Arc::new(MemoryAssetProvider::new()),
            Arc::new(MemoryPackageProvider::new()),
        )
    }

    #[test]
    fn close_session_task_waits_for_active_lock_and_discards_session() {
        let shared: SharedSession = Arc::new(Mutex::new(Some(test_session())));
        let guard = shared.lock().unwrap();
        let task = CloseSessionTask {
            session: Arc::clone(&shared),
        };
        let handle = thread::spawn(move || task.discard());
        assert!(!handle.is_finished());
        drop(guard);
        assert!(handle.join().unwrap().is_ok());
        assert!(shared.lock().unwrap().is_none());
    }
}
