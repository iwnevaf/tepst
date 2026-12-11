// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#28)

//! Tauri command。型変換と I/O の橋渡しだけを行う（02 §8 の 2）。
//! 名前は `docs/03_rust_engine.md` §5 の表にそろえる。

#![allow(
    clippy::needless_pass_by_value,
    reason = "#[tauri::command] の引数は値で受け取る"
)]

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use percent_encoding::percent_decode_str;
use serde::Deserialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{
    Builder, Emitter, Manager, State, WebviewWindow, WindowEvent, Wry, async_runtime,
    generate_handler,
};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};
use tepst_model::{
    CheckResult, EngineVersion, ErrorPayload, MathCheckRequest, MathCheckResult, MathRenderResult,
    PreviewResult, TepstError, load_options,
};
use tepst_native::{
    AppSettings, AppSettingsPatch, AssetStoreHandle, BundledFonts, DocumentFiles, FileHandle,
    IMAGE_EXTENSIONS, OpenedFile, PACKAGE_EXTENSION, PackageCache, PickedAsset, RecentFile,
    RecentFilesStore, SameNamePdfResult, SettingsStore, StoredAsset,
};
use tepst_render::{AssetProvider, MemoryAssetProvider, PackageProvider};

/// 閉じる前の確認を JS へ知らせるイベント名。
pub const BEFORE_CLOSE_EVENT: &str = "tepst://before-close";

/// ウィンドウを閉じる前の確認（`onBeforeClose`）の制御。
#[derive(Debug, Default)]
pub struct CloseGuard {
    guarded: AtomicBool,
    allow_close: AtomicBool,
}

impl CloseGuard {
    /// JS 側に `onBeforeClose` ハンドラが登録されているかを設定する。
    pub fn set_guarded(&self, enabled: bool) {
        self.guarded.store(enabled, Ordering::SeqCst);
        if !enabled {
            self.allow_close.store(false, Ordering::SeqCst);
        }
    }

    /// 次の `CloseRequested` を止めずに閉じることを許す。
    pub fn allow_next_close(&self) {
        self.allow_close.store(true, Ordering::SeqCst);
    }

    /// `window.close()` が失敗したときに、許可フラグを戻す。
    pub fn cancel_allow_close(&self) {
        self.allow_close.store(false, Ordering::SeqCst);
    }

    /// 閉じるのを止めて JS 側へ確認イベントを送るべきなら `true` を返す。
    pub fn should_intercept(&self) -> bool {
        if self.allow_close.swap(false, Ordering::SeqCst) {
            return false;
        }
        self.guarded.load(Ordering::SeqCst)
    }
}

use crate::associated_files::AssociatedFiles;
#[cfg(windows)]
use crate::associated_files::forward_launch;
use crate::math_renderers::MathRenderers;
use crate::sessions::Sessions;

/// `platform_save_binary` の本文以外の引数を入れるヘッダ。
///
/// バイト列を生のまま本文で渡す（03 §5.1）と、JSON の引数を一緒に渡せない。
/// ヘッダには ASCII しか入らないので、JS 側で `encodeURIComponent` した JSON を入れる。
const SAVE_OPTIONS_HEADER: &str = "tepst-save-options";

/// `platform_import_image` の置き場のトークンを入れるヘッダ。値は [`SAVE_OPTIONS_HEADER`] と同じく
/// JS 側で `encodeURIComponent` する。
const ASSET_STORE_HEADER: &str = "tepst-asset-store";

/// `platform_save_same_name_pdf` の `.tepst` のトークンと上書きの指定を入れるヘッダ。値は [`SAVE_OPTIONS_HEADER`] と同じく
/// JS 側で `encodeURIComponent` した JSON（`{ file, overwrite }`）にする。
const SAME_NAME_PDF_HEADER: &str = "tepst-same-name-pdf";

/// 画像のダイアログの絞り込みの名前（言語に依らない、形式の名前）。
const IMAGE_FILTER_NAME: &str = "PNG / JPEG / GIF / WebP / SVG";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileFilter {
    name: String,
    extensions: Vec<String>,
}

/// `platform_save_same_name_pdf` の本文以外の引数。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SameNamePdfOptions {
    /// `.tepst` の `FileHandle.id`（トークン）。
    file: String,
    overwrite: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveOptions {
    suggested_name: String,
    filters: Vec<FileFilter>,
}

pub(crate) fn internal_error(message: impl Into<String>) -> ErrorPayload {
    ErrorPayload::from(TepstError::Internal {
        message: message.into(),
    })
}

/// 重い処理をスレッドプールで実行する。
async fn run_blocking<T: Send + 'static>(
    run: impl FnOnce() -> Result<T, ErrorPayload> + Send + 'static,
) -> Result<T, ErrorPayload> {
    async_runtime::spawn_blocking(run)
        .await
        .map_err(|error| internal_error(error.to_string()))?
}

/// 保存形式を読む。
///
/// 引数の型を `DocumentFormat` にすると、不正な値は Tauri の引数の処理で文字列のエラーになり、
/// `{ code, message }` の形にならない（02 §8 の 8）。napi・WASM と同じく、ここで `INTERNAL` にする。
fn parse_format(format: serde_json::Value) -> Result<tepst_model::DocumentFormat, ErrorPayload> {
    serde_json::from_value(format).map_err(|error| internal_error(error.to_string()))
}

#[tauri::command]
async fn engine_open_document(
    text: String,
    format: serde_json::Value,
) -> Result<tepst_model::OpenedDocument, ErrorPayload> {
    let format = parse_format(format)?;
    run_blocking(move || {
        Ok(tepst_model::open_document(
            &text,
            format,
            &mut tepst_native::SystemIdSource,
        )?)
    })
    .await
}

#[tauri::command]
async fn engine_write_document(
    text: String,
    format: serde_json::Value,
) -> Result<String, ErrorPayload> {
    let format = parse_format(format)?;
    run_blocking(move || {
        let document = tepst_model::load(&text)?;
        Ok(tepst_model::write_canonical(&document, format)?)
    })
    .await
}

/// トークンを読む。文字列でない値は、Tauri の引数の処理で文字列のエラーにせず `INTERNAL` にする（[`parse_format`] と同じ）。
fn parse_token(token: serde_json::Value) -> Result<String, ErrorPayload> {
    serde_json::from_value(token).map_err(|error| internal_error(error.to_string()))
}

/// セッションが読むアセット。置き場が無ければ、アセットの無いセッションにする。
fn session_assets(
    files: &DocumentFiles,
    store_id: Option<serde_json::Value>,
) -> Result<Arc<dyn AssetProvider>, ErrorPayload> {
    Ok(match store_id {
        Some(store) => Arc::new(files.store_assets(&parse_token(store)?)?),
        None => Arc::new(MemoryAssetProvider::new()),
    })
}

/// セッションを開く。`store_id`（`EngineInit.assets` のトークン）があれば、その置き場から
/// 画像を読む（03 §3・§5.1）。覚えのないトークンは `INTERNAL` にする。
#[tauri::command]
fn engine_open(
    sessions: State<'_, Arc<Sessions>>,
    files: State<'_, Arc<DocumentFiles>>,
    store_id: Option<serde_json::Value>,
) -> Result<u32, ErrorPayload> {
    Ok(sessions.open(session_assets(&files, store_id)?)?)
}

#[tauri::command]
async fn engine_preview(
    sessions: State<'_, Arc<Sessions>>,
    session_id: u32,
    doc_json: String,
    opts_json: String,
) -> Result<PreviewResult, ErrorPayload> {
    let sessions = Arc::clone(&sessions);
    run_blocking(move || Ok(sessions.preview(session_id, &doc_json, &opts_json)?)).await
}

#[tauri::command]
async fn engine_check(
    sessions: State<'_, Arc<Sessions>>,
    session_id: u32,
    doc_json: String,
    opts_json: String,
) -> Result<CheckResult, ErrorPayload> {
    let sessions = Arc::clone(&sessions);
    run_blocking(move || Ok(sessions.check(session_id, &doc_json, &opts_json)?)).await
}

#[tauri::command]
async fn engine_export_pdf(
    sessions: State<'_, Arc<Sessions>>,
    session_id: u32,
    doc_json: String,
    opts_json: String,
) -> Result<Response, ErrorPayload> {
    let sessions = Arc::clone(&sessions);
    let pdf =
        run_blocking(move || Ok(sessions.export_pdf(session_id, &doc_json, &opts_json)?)).await?;
    // JSON の配列にせず、生のバイト列で返す（03 §5.1）
    Ok(Response::new(pdf))
}

#[tauri::command]
fn engine_close(sessions: State<'_, Arc<Sessions>>, session_id: u32) -> Result<(), ErrorPayload> {
    Ok(sessions.close(session_id)?)
}

#[tauri::command]
fn engine_open_math_renderer(
    renderers: State<'_, Arc<MathRenderers>>,
) -> Result<u32, ErrorPayload> {
    Ok(renderers.open()?)
}

/// 数式を描く。セッションと別の表・別のロックなので、プレビューのコンパイル中でも描ける（03 §5.1）。
#[tauri::command]
async fn engine_render_math(
    renderers: State<'_, Arc<MathRenderers>>,
    renderer_id: u32,
    request_json: String,
) -> Result<MathRenderResult, ErrorPayload> {
    let renderers = Arc::clone(&renderers);
    run_blocking(move || Ok(renderers.render(renderer_id, &request_json)?)).await
}

/// 実行中の Tepst エンジンの版とビルド識別子を返す。
#[tauri::command]
fn engine_version() -> EngineVersion {
    tepst_render::engine_version()
}

/// 数式 1 つの書き方だけを検査する（03 §2.7）。コンパイルはしないので、数式の描画の表を使わない。
#[tauri::command]
async fn engine_check_math(request_json: String) -> Result<MathCheckResult, ErrorPayload> {
    run_blocking(move || {
        let request: MathCheckRequest = load_options(&request_json)?;
        Ok(tepst_render::check_math(&request)?)
    })
    .await
}

#[tauri::command]
fn engine_close_math_renderer(
    renderers: State<'_, Arc<MathRenderers>>,
    renderer_id: u32,
) -> Result<(), ErrorPayload> {
    Ok(renderers.close(renderer_id)?)
}

/// `encodeURIComponent` したヘッダの値を戻す。
fn decode_header(header: &str) -> Result<Cow<'_, str>, ErrorPayload> {
    percent_decode_str(header)
        .decode_utf8()
        .map_err(|error| internal_error(error.to_string()))
}

fn header<'a>(request: &'a Request<'_>, name: &str) -> Option<&'a str> {
    request.headers().get(name)?.to_str().ok()
}

fn parse_save_options(header: &str) -> Result<SaveOptions, ErrorPayload> {
    serde_json::from_str(&decode_header(header)?).map_err(|error| internal_error(error.to_string()))
}

fn save_options(request: &Request<'_>) -> Result<SaveOptions, ErrorPayload> {
    parse_save_options(
        header(request, SAVE_OPTIONS_HEADER)
            .ok_or_else(|| internal_error("保存の指定がありません"))?,
    )
}

fn file_handle(path: &Path) -> FileHandle {
    FileHandle {
        id: path.to_string_lossy().into_owned(),
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
    }
}

/// 窓を親にしたファイルのダイアログを作る。
fn file_dialog(window: &WebviewWindow) -> FileDialogBuilder<Wry> {
    let dialog = window.dialog().file();
    // 親の窓を渡してモーダルにする。窓の後ろに隠れると、閉じるまで出力のボタンが押せなくなる
    #[cfg(desktop)]
    let dialog = dialog.set_parent(window);
    dialog
}

/// ダイアログの結果をパスにする。キャンセルされたら `None`。
fn dialog_path(path: Option<FilePath>) -> Result<Option<PathBuf>, ErrorPayload> {
    path.map(|path| {
        path.into_path()
            .map_err(|error| internal_error(error.to_string()))
    })
    .transpose()
}

/// 保存先をダイアログで選ぶ。キャンセルされたら `None`。
fn pick_save_path(
    window: &WebviewWindow,
    options: &SaveOptions,
) -> Result<Option<PathBuf>, ErrorPayload> {
    let mut dialog = file_dialog(window).set_file_name(&options.suggested_name);
    for filter in &options.filters {
        let extensions: Vec<&str> = filter.extensions.iter().map(String::as_str).collect();
        dialog = dialog.add_filter(&filter.name, &extensions);
    }
    dialog_path(dialog.blocking_save_file())
}

/// バイト列をダイアログで選んだファイルに保存する。
///
/// 保存先は Rust 側で選ぶので、JS から任意のパスには書けず、ダイアログの権限も JS に渡さなくて済む。
#[tauri::command]
async fn platform_save_binary(
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<Option<FileHandle>, ErrorPayload> {
    let options = save_options(&request)?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err(internal_error("保存するバイト列がありません"));
    };
    let data = data.clone();
    // blocking_save_file はダイアログが閉じるまで止まるので、スレッドプールで実行する
    run_blocking(move || {
        let Some(path) = pick_save_path(&window, &options)? else {
            return Ok(None);
        };
        tepst_native::write_binary(&path, &data)?;
        Ok(Some(file_handle(&path)))
    })
    .await
}

/// `platform_save_same_name_pdf` の本体。ヘッダの値（`encodeURIComponent` した JSON）を読み、PDF を書く。
fn save_same_name_pdf(
    files: &DocumentFiles,
    header: Option<&str>,
    data: &[u8],
) -> Result<SameNamePdfResult, ErrorPayload> {
    let header = header.ok_or_else(|| internal_error("PDF の出力先の指定がありません"))?;
    let options: SameNamePdfOptions = serde_json::from_str(&decode_header(header)?)
        .map_err(|error| internal_error(error.to_string()))?;
    Ok(files.save_same_name_pdf(&options.file, data, options.overwrite)?)
}

/// 開いている `.tepst` と同じフォルダに、拡張子を `.pdf` に替えた名前で PDF を書く（#555）。
///
/// バイト列は `platform_save_binary` と同じく本文で生のまま受け取り、トークンと上書きの指定はヘッダで受け取る。
/// パスは `DocumentFiles` がトークンから引くので、JS から任意のパスには書けない。
#[tauri::command]
async fn platform_save_same_name_pdf(
    files: State<'_, Arc<DocumentFiles>>,
    request: Request<'_>,
) -> Result<SameNamePdfResult, ErrorPayload> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err(internal_error("書く PDF のバイト列がありません"));
    };
    let data = data.clone();
    let header = header(&request, SAME_NAME_PDF_HEADER).map(str::to_owned);
    let files = Arc::clone(&files);
    run_blocking(move || save_same_name_pdf(&files, header.as_deref(), &data)).await
}

/// `.tepst` をダイアログで選んで開く。キャンセルされたら `None`。
///
/// パスは Rust 側の `DocumentFiles` だけが持ち、JS には不透明なトークン（`FileHandle.id`）を返す（03 §5.1）。
#[tauri::command]
async fn platform_open_document(
    window: WebviewWindow,
    files: State<'_, Arc<DocumentFiles>>,
    recent: State<'_, Arc<RecentFilesStore>>,
) -> Result<Option<OpenedFile>, ErrorPayload> {
    let files = Arc::clone(&files);
    let recent = Arc::clone(&recent);
    // blocking_pick_file はダイアログが閉じるまで止まるので、スレッドプールで実行する
    run_blocking(move || {
        let picked = file_dialog(&window)
            .add_filter("Tepst", &[PACKAGE_EXTENSION])
            .blocking_pick_file();
        let Some(path) = dialog_path(picked)? else {
            return Ok(None);
        };
        open_file(&files, &recent, &path).map(Some)
    })
    .await
}

fn open_file(
    files: &DocumentFiles,
    recent: &RecentFilesStore,
    path: &Path,
) -> Result<OpenedFile, ErrorPayload> {
    let opened = files.open(path)?;
    let _ = recent.record(path);
    Ok(opened)
}

/// OS から届いたパスをキューから取り出して開く。画面からパスは受け取らない。
#[tauri::command]
async fn platform_open_associated_file(
    window: WebviewWindow,
    associated: State<'_, AssociatedFiles>,
    files: State<'_, Arc<DocumentFiles>>,
    recent: State<'_, Arc<RecentFilesStore>>,
) -> Result<Option<OpenedFile>, ErrorPayload> {
    let Some(path) = associated.take_next(&window) else {
        return Ok(None);
    };
    let files = Arc::clone(&files);
    let recent = Arc::clone(&recent);
    run_blocking(move || open_file(&files, &recent, &path).map(Some)).await
}

/// 文書を、置き場（`store_id`）の画像と一緒に `.tepst` に保存する。
///
/// `target`（`FileHandle.id`）があれば、そのトークンのファイルに上書きする。覚えのないトークンは拒否する。
/// 無ければダイアログで保存先を選び、キャンセルされたら `None` を返す。JS から任意のパスには書けない。
#[tauri::command]
async fn platform_save_document(
    window: WebviewWindow,
    files: State<'_, Arc<DocumentFiles>>,
    recent: State<'_, Arc<RecentFilesStore>>,
    doc_json: String,
    store_id: serde_json::Value,
    target: Option<String>,
) -> Result<Option<FileHandle>, ErrorPayload> {
    let store = parse_token(store_id)?;
    let files = Arc::clone(&files);
    let recent = Arc::clone(&recent);
    run_blocking(move || {
        let document = tepst_model::load(&doc_json)?;
        save_document(&files, &recent, document, &store, target, |document| {
            file_dialog(&window)
                .set_file_name(tepst_native::suggested_file_name(document))
                .add_filter("Tepst", &[PACKAGE_EXTENSION])
                .blocking_save_file()
        })
    })
    .await
}

/// `platform_save_document` の本体。`pick` は保存先のダイアログで、置き場を確かめてから出す。
fn save_document(
    files: &DocumentFiles,
    recent: &RecentFilesStore,
    document: tepst_model::Document,
    store: &str,
    target: Option<String>,
    pick: impl FnOnce(&tepst_model::Document) -> Option<FilePath>,
) -> Result<Option<FileHandle>, ErrorPayload> {
    if let Some(token) = target {
        let saved = files.save(&token, document, store)?;
        if let Ok(path) = files.path_for_token(&token) {
            let _ = recent.record(&path);
        }
        return Ok(Some(saved));
    }
    // 覚えのない置き場では、ダイアログを出さずに断る
    files.check_store(store)?;
    let Some(path) = dialog_path(pick(&document))? else {
        return Ok(None);
    };
    let saved = files.save_as(&path, document, store)?;
    let _ = recent.record(&path);
    Ok(Some(saved))
}

/// 新しい文書の、空の置き場を作る。
#[tauri::command]
async fn platform_create_asset_store(
    files: State<'_, Arc<DocumentFiles>>,
) -> Result<AssetStoreHandle, ErrorPayload> {
    let files = Arc::clone(&files);
    run_blocking(move || Ok(files.create_asset_store()?)).await
}

/// 置き場を確かめてから `pick` でダイアログを出し、選んだ画像を取り込む。キャンセルされたら `None`。
fn import_picked(
    files: &DocumentFiles,
    store: &str,
    pick: impl FnOnce() -> Option<FilePath>,
) -> Result<Option<PickedAsset>, ErrorPayload> {
    // 覚えのない置き場では、ダイアログを出さずに断る
    files.check_store(store)?;
    let Some(path) = dialog_path(pick())? else {
        return Ok(None);
    };
    Ok(Some(files.import_image_file(store, &path)?))
}

/// 画像をダイアログで選び、置き場に取り込む。キャンセルされたら `None`。パスは JS に渡さない。
#[tauri::command]
async fn platform_pick_image(
    window: WebviewWindow,
    files: State<'_, Arc<DocumentFiles>>,
    store_id: serde_json::Value,
) -> Result<Option<PickedAsset>, ErrorPayload> {
    let store = parse_token(store_id)?;
    let files = Arc::clone(&files);
    run_blocking(move || {
        import_picked(&files, &store, || {
            file_dialog(&window)
                .add_filter(IMAGE_FILTER_NAME, IMAGE_EXTENSIONS)
                .blocking_pick_file()
        })
    })
    .await
}

/// 本文のバイト列の画像を取り込む。`store` は [`ASSET_STORE_HEADER`] の値。
fn import_bytes(
    files: &DocumentFiles,
    store: Option<&str>,
    data: &[u8],
) -> Result<PickedAsset, ErrorPayload> {
    let store = store.ok_or_else(|| internal_error("画像の置き場の指定がありません"))?;
    Ok(files.import_image_bytes(&decode_header(store)?, data)?)
}

/// 貼り付け・ドロップされた画像のバイト列を、置き場に取り込む。
///
/// バイト列は `platform_save_binary` と同じく本文で生のまま受け取り、置き場のトークンはヘッダで受け取る。
#[tauri::command]
async fn platform_import_image(
    files: State<'_, Arc<DocumentFiles>>,
    request: Request<'_>,
) -> Result<PickedAsset, ErrorPayload> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err(internal_error("取り込む画像のバイト列がありません"));
    };
    let data = data.clone();
    let store = header(&request, ASSET_STORE_HEADER).map(str::to_owned);
    let files = Arc::clone(&files);
    run_blocking(move || import_bytes(&files, store.as_deref(), &data)).await
}

/// 置き場の画像を読み、中身の末尾にメディアタイプの添字（`IMAGE_MEDIA_TYPES`）の 1 バイトを足す。
fn read_asset(
    files: &DocumentFiles,
    store: &str,
    id: &str,
    max_edge: Option<u32>,
) -> Result<Vec<u8>, ErrorPayload> {
    let image = match max_edge {
        Some(max_edge) => files.read_editor_asset(store, id, max_edge)?,
        None => files.read_asset(store, id)?,
    };
    let index = image.media_type_index();
    let mut data = image.data;
    data.push(index);
    Ok(data)
}

/// 置き場の画像を、エディタに表示するために読む（#490）。
///
/// JSON にせず、生のバイト列で返す（03 §5.1）。応答は本文だけでヘッダを返せないので、中身で判定した
/// 形式は末尾の 1 バイト（`IMAGE_MEDIA_TYPES` の添字）で渡す。
#[tauri::command]
async fn platform_read_asset(
    files: State<'_, Arc<DocumentFiles>>,
    store_id: serde_json::Value,
    id: serde_json::Value,
    max_edge: Option<u32>,
) -> Result<Response, ErrorPayload> {
    let store = parse_token(store_id)?;
    let id = parse_token(id)?;
    let files = Arc::clone(&files);
    run_blocking(move || read_asset(&files, &store, &id, max_edge).map(Response::new)).await
}

/// 置き場の、開いたときからのアセットの一覧を返す（#503）。
#[tauri::command]
async fn platform_list_assets(
    files: State<'_, Arc<DocumentFiles>>,
    store_id: serde_json::Value,
) -> Result<Vec<StoredAsset>, ErrorPayload> {
    let store = parse_token(store_id)?;
    let files = Arc::clone(&files);
    run_blocking(move || Ok(files.list_assets(&store)?)).await
}

/// JS から受け取った値の形を確かめてから、印を付ける・外す。形の誤りは `INTERNAL`。
fn set_assets_excluded(
    files: &DocumentFiles,
    store_id: serde_json::Value,
    ids: serde_json::Value,
    excluded: serde_json::Value,
) -> Result<(), ErrorPayload> {
    let store = parse_token(store_id)?;
    let ids: Vec<String> =
        serde_json::from_value(ids).map_err(|error| internal_error(error.to_string()))?;
    let excluded: bool =
        serde_json::from_value(excluded).map_err(|error| internal_error(error.to_string()))?;
    Ok(files.set_assets_excluded(&store, &ids, excluded)?)
}

/// 置き場のアセットに「保存で書かない」の印を付ける・外す（#503）。
#[tauri::command]
async fn platform_set_assets_excluded(
    files: State<'_, Arc<DocumentFiles>>,
    store_id: serde_json::Value,
    ids: serde_json::Value,
    excluded: serde_json::Value,
) -> Result<(), ErrorPayload> {
    let files = Arc::clone(&files);
    run_blocking(move || set_assets_excluded(&files, store_id, ids, excluded)).await
}

/// 最近使ったファイルの一覧（不透明な `id` と表示名・日時のみ）を返す。
#[tauri::command]
async fn platform_recent_files(
    recent: State<'_, Arc<RecentFilesStore>>,
) -> Result<Vec<RecentFile>, ErrorPayload> {
    let recent = Arc::clone(&recent);
    run_blocking(move || Ok(recent.list()?)).await
}

/// 最近使ったファイルを不透明な `id` で開く。覚えのない `id` は `INTERNAL` で拒否する。
#[tauri::command]
async fn platform_open_recent_file(
    files: State<'_, Arc<DocumentFiles>>,
    recent: State<'_, Arc<RecentFilesStore>>,
    id: String,
) -> Result<OpenedFile, ErrorPayload> {
    let files = Arc::clone(&files);
    let recent = Arc::clone(&recent);
    run_blocking(move || {
        let path = recent.resolve_path(&id)?;
        open_file(&files, &recent, &path)
    })
    .await
}

/// アプリ設定を読む。
#[tauri::command]
async fn platform_get_settings(
    settings: State<'_, Arc<SettingsStore>>,
) -> Result<AppSettings, ErrorPayload> {
    let settings = Arc::clone(&settings);
    run_blocking(move || Ok(settings.get()?)).await
}

/// アプリ設定の一部を更新して保存する。
#[tauri::command]
async fn platform_set_settings(
    settings: State<'_, Arc<SettingsStore>>,
    patch_json: String,
) -> Result<(), ErrorPayload> {
    let settings = Arc::clone(&settings);
    run_blocking(move || {
        let patch: AppSettingsPatch = tepst_model::load_options(&patch_json)?;
        settings.set(&patch)?;
        Ok(())
    })
    .await
}

/// ウィンドウのタイトルを更新する（04 §5）。
#[tauri::command]
fn platform_set_window_title(window: WebviewWindow, title: String) -> Result<(), ErrorPayload> {
    window
        .set_title(&title)
        .map_err(|error| internal_error(error.to_string()))
}

/// 閉じる前の確認ハンドラの有無を Rust 側へ伝える。
#[tauri::command]
fn platform_set_close_guard(guard: State<'_, Arc<CloseGuard>>, enabled: bool) {
    guard.set_guarded(enabled);
}

/// 閉じる前の確認を通過した後にウィンドウを閉じる。
#[tauri::command]
fn platform_confirm_close(
    window: WebviewWindow,
    guard: State<'_, Arc<CloseGuard>>,
) -> Result<(), ErrorPayload> {
    guard.allow_next_close();
    if let Err(error) = window.close() {
        guard.cancel_allow_close();
        return Err(internal_error(error.to_string()));
    }
    Ok(())
}

/// ウィンドウを閉じる要求を出す（`CloseRequested` を経由して `onBeforeClose` が走る）。
#[tauri::command]
fn platform_request_close(window: WebviewWindow) -> Result<(), ErrorPayload> {
    window
        .close()
        .map_err(|error| internal_error(error.to_string()))
}

/// コマンドとプラグインを登録した Tauri のビルダーを作る。
///
/// `files` は開いた文書のファイルの管理表で、アプリを終えるときに作業ディレクトリを消す（`main.rs`）。
/// `fonts` は同梱フォントで、セッションと数式の描画で共有する（03 §3.3）。
pub fn builder(files: Arc<DocumentFiles>, fonts: Arc<BundledFonts>) -> Builder<Wry> {
    let close_guard = Arc::new(CloseGuard::default());
    let close_guard_for_event = Arc::clone(&close_guard);
    let builder = Builder::default()
        .manage(AssociatedFiles::from_current_launch())
        .manage(crate::native_menu::NativeMenu::default());
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        forward_launch(app, args, &cwd);
    }));
    let fonts_for_setup = Arc::clone(&fonts);
    builder
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            // 設定と最近使ったファイルの保存先は Tauri の path API から渡す（02 §7.2 の 1）
            let config_dir = app.path().app_config_dir()?;
            app.manage(Arc::new(SettingsStore::new(&config_dir)));
            app.manage(Arc::new(RecentFilesStore::new(&config_dir)));
            // `@preview` パッケージのキャッシュ先は Tauri の cache path から渡す（02 §7.2 の 1、03 §3.2）
            let cache_dir = app.path().app_cache_dir()?;
            let packages: Arc<dyn PackageProvider> =
                Arc::new(PackageCache::new(cache_dir.join("packages")));
            app.manage(Arc::new(Sessions::new(fonts_for_setup, packages)));
            if let Some(window) = app.get_webview_window("main") {
                window.on_menu_event(|window, event| {
                    crate::native_menu::on_menu_event(window, &event);
                });
            }
            Ok(())
        })
        .on_window_event(move |window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && close_guard_for_event.should_intercept()
            {
                api.prevent_close();
                let _ = window.emit(BEFORE_CLOSE_EVENT, ());
            }
        })
        .manage(files)
        .manage(close_guard)
        .manage(Arc::new(MathRenderers::new(fonts)))
        .invoke_handler(generate_handler![
            engine_open_document,
            engine_write_document,
            engine_open,
            engine_preview,
            engine_check,
            engine_export_pdf,
            engine_close,
            engine_open_math_renderer,
            engine_render_math,
            engine_check_math,
            engine_version,
            engine_close_math_renderer,
            platform_save_binary,
            platform_save_same_name_pdf,
            platform_open_document,
            platform_open_associated_file,
            platform_save_document,
            platform_create_asset_store,
            platform_pick_image,
            platform_import_image,
            platform_read_asset,
            platform_list_assets,
            platform_set_assets_excluded,
            platform_recent_files,
            platform_open_recent_file,
            platform_get_settings,
            platform_set_settings,
            platform_set_window_title,
            platform_set_close_guard,
            platform_confirm_close,
            platform_request_close,
            crate::native_menu::platform_set_native_menu,
        ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn package() -> serde_json::Value {
        serde_json::json!("package")
    }

    #[test]
    fn document_command_writes_the_shared_canonical_fixture() {
        let input = include_str!("../../../../crates/tepst-model/tests/fixtures/v1/paragraph.json");
        let expected =
            include_str!("../../../../crates/tepst-model/tests/fixtures/canonical/paragraph.json");
        let result =
            tauri::async_runtime::block_on(engine_write_document(input.to_owned(), package()))
                .unwrap();
        assert_eq!(result, expected);
    }

    #[test]
    fn document_commands_repair_and_round_trip() {
        let text = include_str!("../../../../fixtures/documents/paragraph-en.json");
        tauri::async_runtime::block_on(async {
            let opened = engine_open_document(text.to_owned(), package())
                .await
                .unwrap();
            assert!(opened.signs.detected);
            assert!(!opened.signs.has_bom);
            assert_eq!(opened.signs.unmarked_ids, 1);
            assert_eq!(opened.signs.invalid_ids, 0);
            assert_eq!(opened.signs.duplicate_ids, 0);
            assert_eq!(
                opened.signs.canonical,
                tepst_model::CanonicalMatch::Mismatched
            );
            let input = serde_json::to_string(&opened.document).unwrap();
            let canonical = engine_write_document(input, package()).await.unwrap();
            let reopened = engine_open_document(canonical, package()).await.unwrap();
            assert_eq!(reopened.document, opened.document);
            assert!(!reopened.signs.detected);
        });
    }

    #[test]
    fn folder_format_drops_updated_at() {
        let input = include_str!("../../../../crates/tepst-model/tests/fixtures/v1/paragraph.json");
        let result = tauri::async_runtime::block_on(engine_write_document(
            input.to_owned(),
            serde_json::json!("folder"),
        ))
        .unwrap();
        assert!(!result.contains("updatedAt"));
    }

    #[test]
    fn document_command_errors_have_the_common_shape() {
        let text = include_str!("../../../../fixtures/documents/paragraph-en.json");
        tauri::async_runtime::block_on(async {
            // 不正な形式は、文書も不正でも先に INTERNAL になる（napi・WASM と同じ順序）
            for format in [serde_json::json!("invalid"), serde_json::json!(1)] {
                let error = engine_open_document("{".to_owned(), format.clone())
                    .await
                    .err()
                    .unwrap();
                assert_eq!(error.code, tepst_model::ErrorCode::Internal);
                let error = engine_write_document("{".to_owned(), format)
                    .await
                    .err()
                    .unwrap();
                assert_eq!(error.code, tepst_model::ErrorCode::Internal);
            }
            let error = engine_open_document("{".to_owned(), package())
                .await
                .err()
                .unwrap();
            assert_eq!(error.code, tepst_model::ErrorCode::InvalidDocument);
            let too_new = text.replacen("\"schemaVersion\": 1", "\"schemaVersion\": 999", 1);
            let error = engine_open_document(too_new, package())
                .await
                .err()
                .unwrap();
            assert_eq!(error.code, tepst_model::ErrorCode::UnsupportedSchema);
            // 失敗の後も、同じ操作を続けて使える
            assert!(
                engine_open_document(text.to_owned(), package())
                    .await
                    .is_ok()
            );
        });
    }

    #[test]
    fn parses_percent_encoded_save_options() {
        // encodeURIComponent('{"suggestedName":"文書.pdf","filters":[{"name":"PDF","extensions":["pdf"]}]}')
        let header = "%7B%22suggestedName%22%3A%22%E6%96%87%E6%9B%B8.pdf%22%2C%22filters%22%3A%5B%7B%22name%22%3A%22PDF%22%2C%22extensions%22%3A%5B%22pdf%22%5D%7D%5D%7D";
        let options = parse_save_options(header).unwrap();
        assert_eq!(options.suggested_name, "文書.pdf");
        assert_eq!(options.filters[0].name, "PDF");
        assert_eq!(options.filters[0].extensions, ["pdf"]);
    }

    #[test]
    fn broken_save_options_is_internal_error() {
        let error = parse_save_options("not-json").err().unwrap();
        assert_eq!(error.code, tepst_model::ErrorCode::Internal);
    }

    /// 開いて保存する数。apps/electron/src/main/engine.contract.test.ts の `NUMBER_INPUTS` と同じ（#156・#544）
    const NUMBER_INPUTS: [&str; 11] = [
        "1",
        "1.0",
        "1e2",
        "-0",
        "0.000001",
        "1e16",
        "1.4000000000000001",
        "9007199254740991",
        "9007199254740993",
        "18446744073709551617",
        "1e-400",
    ];
    /// `NUMBER_INPUTS` を開いた command の結果を、IPC で送る JSON にしたときの表記。`serde_json` の表記で、
    /// `write_canonical` の表記（05 §4.2。crates/tepst-model/src/canonical.rs のテスト）と同じ
    const NUMBER_IPC: [&str; 11] = [
        "1",
        "1.0",
        "100.0",
        "-0.0",
        "1e-6",
        "1e+16",
        "1.4000000000000001",
        "9007199254740991",
        "9007199254740993",
        "1.8446744073709552e+19",
        "0.0",
    ];
    /// `NUMBER_IPC` を画面が `JSON.parse` して `JSON.stringify` した表記。画面が保存の command に渡す
    const NUMBER_STRINGIFIED: [&str; 11] = [
        "1",
        "1",
        "100",
        "0",
        "0.000001",
        "10000000000000000",
        "1.4000000000000001",
        "9007199254740991",
        "9007199254740992",
        "18446744073709552000",
        "0",
    ];
    /// 保存した document.json の表記。apps/electron/src/main/engine.contract.test.ts の `NUMBER_SAVED` と同じ
    const NUMBER_SAVED: [&str; 11] = [
        "1",
        "1",
        "100",
        "0",
        "1e-6",
        "10000000000000000",
        "1.4000000000000001",
        "9007199254740991",
        "9007199254740992",
        "1.8446744073709552e+19",
        "0",
    ];

    /// 未知のノードに数の並びを置いた文書。`serde_json::Value` を通すと表記が消えるので、文字列のまま差し込む
    fn document_with_numbers(literals: &[&str]) -> String {
        include_str!("../../../../fixtures/documents/paragraph-en.json").replacen(
            "\"body\": [",
            &format!(
                "\"body\": [{{ \"type\": \"ext.sample.numbers\", \"id\": \"n\", \"v\": [{}] }},",
                literals.join(", ")
            ),
            1,
        )
    }

    /// JSON の文字列の `"v": [...]` の数を、表記のまま取り出す（空白の有無によらない）
    fn numbers_in(text: &str) -> Vec<String> {
        let start = text.find("\"v\":").expect("v がある") + "\"v\":".len();
        let rest = text[start..].trim_start().strip_prefix('[').expect("配列");
        let end = rest.find(']').expect("配列の終わり");
        rest[..end]
            .split(',')
            .map(|literal| literal.trim().to_owned())
            .collect()
    }

    /// `document_json` を持つ `.tepst` を作る（先頭は非圧縮の `mimetype`。05 §4.1）
    fn write_package(path: &Path, document_json: &str) {
        use std::io::Write as _;
        use zip::write::{SimpleFileOptions, ZipWriter};
        let mut writer = ZipWriter::new(std::fs::File::create(path).unwrap());
        writer
            .start_file(
                "mimetype",
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(b"application/vnd.tepst+zip").unwrap();
        writer
            .start_file("document.json", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(document_json.as_bytes()).unwrap();
        writer.finish().unwrap();
    }

    /// `.tepst` の document.json を、製品の読み込みを通さずに文字列で読む
    fn read_document_json(path: &Path) -> String {
        use std::io::Read as _;
        let mut archive = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
        let mut text = String::new();
        archive
            .by_name("document.json")
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        text
    }

    // #544: 開く command の結果を IPC の JSON にしたときの数の表記と、画面が JSON.stringify した文書を保存したときの表記
    #[test]
    fn document_file_commands_keep_numbers_as_doubles() {
        let dir = temp_dir("numbers");
        let files = DocumentFiles::new(dir.join("work"));
        let recent = RecentFilesStore::new(&dir.join("recent"));
        let path = dir.join("numbers.tepst");
        write_package(&path, &document_with_numbers(&NUMBER_INPUTS));

        // platform_open_document の本体。Tauri は command の結果を serde_json で JSON にして IPC で送る
        let opened = open_file(&files, &recent, &path).unwrap();
        let ipc = serde_json::to_string(&opened).unwrap();
        assert_eq!(numbers_in(&ipc), NUMBER_IPC);

        // platform_save_document の本体。画面は IPC の JSON を JSON.parse して、文書を JSON.stringify して渡す
        let save = |doc_json: &str| {
            let document = tepst_model::load(doc_json).unwrap();
            save_document(
                &files,
                &recent,
                document,
                &opened.assets.id,
                Some(opened.handle.id.clone()),
                |_| panic!("上書き保存でダイアログを出した"),
            )
            .unwrap()
            .unwrap()
        };
        assert_eq!(
            save(&document_with_numbers(&NUMBER_STRINGIFIED)),
            opened.handle
        );
        let saved = read_document_json(&path);
        assert_eq!(numbers_in(&saved), NUMBER_SAVED);

        // 開き直すと、IPC の表記は保存した表記のまま（serde_json は NUMBER_SAVED の表記を変えない）
        let reopened = open_file(&files, &recent, &path).unwrap();
        let reopened_ipc = serde_json::to_string(&reopened).unwrap();
        assert_eq!(numbers_in(&reopened_ipc), NUMBER_SAVED);
        // 画面がそれを JSON.parse して JSON.stringify すると、値が同じなので、表記は再び NUMBER_STRINGIFIED になる。
        // 保存し直しても、保存のたびに変わる meta.updatedAt のほかは同じ document.json になる
        save(&document_with_numbers(&NUMBER_STRINGIFIED));
        let without_updated_at = |text: &str| {
            text.lines()
                .filter(|line| !line.trim_start().starts_with("\"updatedAt\":"))
                .collect::<Vec<_>>()
                .join("\n")
        };
        assert_eq!(
            without_updated_at(&read_document_json(&path)),
            without_updated_at(&saved)
        );

        // double の範囲を超える数がある文書は開かない
        let too_large = dir.join("too-large.tepst");
        write_package(&too_large, &document_with_numbers(&["1e400"]));
        let error = open_file(&files, &recent, &too_large).err().unwrap();
        assert_eq!(error.code, tepst_model::ErrorCode::InvalidDocument);
        assert!(
            error.message.contains("数値が大きすぎて"),
            "{}",
            error.message
        );

        files.remove_work_dirs();
        std::fs::remove_dir_all(dir).unwrap();
    }

    const PNG: &[u8] = include_bytes!("../../../../crates/tepst-native/tests/images/tiny.png");

    fn temp_dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("tepst-tauri-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    // #489: 新規の文書の置き場に取り込み、図として組版し、保存して開き直せる
    #[test]
    fn imported_images_are_compiled_saved_and_reopened() {
        let dir = temp_dir("images");
        let files = DocumentFiles::new(dir.join("work"));
        let fonts = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../resources/fonts");
        let packages: Arc<dyn PackageProvider> = Arc::new(PackageCache::new(dir.join("packages")));
        let sessions = Sessions::new(Arc::new(BundledFonts::new(fonts)), packages);
        let store = files.create_asset_store().unwrap().id;
        // 取り込む前に開いたセッションからも読める
        let id = sessions
            .open(session_assets(&files, Some(store.clone().into())).unwrap())
            .unwrap();

        let source = dir.join("写真.PNG");
        std::fs::write(&source, PNG).unwrap();
        let asset = import_picked(&files, &store, || Some(FilePath::Path(source)))
            .unwrap()
            .unwrap();
        assert_eq!(import_bytes(&files, Some(&store), PNG).unwrap(), asset);
        let mut value: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../fixtures/documents/paragraph-en.json"
        ))
        .unwrap();
        value["body"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "type": "figure",
                "id": "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b93",
                "asset": asset.id,
                "caption": []
            }));
        let doc_json = value.to_string();
        assert!(sessions.export_pdf(id, &doc_json, "{}").is_ok());
        // 置き場の無いセッションからは見えない（上の確認が、置き場の画像を読んだ結果であることの確認）
        let without = sessions
            .open(session_assets(&files, None).unwrap())
            .unwrap();
        assert!(sessions.export_pdf(without, &doc_json, "{}").is_err());

        let path = dir.join("a.tepst");
        let document = tepst_model::load(&doc_json).unwrap();
        files.save_as(&path, document, &store).unwrap();
        let opened = files.open(&path).unwrap();
        assert_ne!(opened.assets.id, store);
        let reopened = sessions
            .open(session_assets(&files, Some(opened.assets.id.into())).unwrap())
            .unwrap();
        let reopened_json = serde_json::to_string(&opened.opened.document).unwrap();
        assert!(sessions.export_pdf(reopened, &reopened_json, "{}").is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn image_commands_reject_bad_tokens_and_images() {
        let dir = temp_dir("image-errors");
        let files = DocumentFiles::new(dir.join("work"));
        let store = files.create_asset_store().unwrap().id;
        for token in [
            serde_json::json!(1),
            serde_json::json!(null),
            serde_json::json!({ "id": store }),
        ] {
            let error = parse_token(token).err().unwrap();
            assert_eq!(error.code, tepst_model::ErrorCode::Internal);
        }
        for token in [serde_json::json!(1), serde_json::json!("unknown")] {
            let error = session_assets(&files, Some(token)).err().unwrap();
            assert_eq!(error.code, tepst_model::ErrorCode::Internal);
        }
        // ヘッダが無い・覚えがない・UTF-8 でない
        for token in [None, Some("unknown"), Some("%FF")] {
            let error = import_bytes(&files, token, PNG).err().unwrap();
            assert_eq!(error.code, tepst_model::ErrorCode::Internal);
        }
        let error = import_bytes(&files, Some(&store), b"text").err().unwrap();
        assert_eq!(error.code, tepst_model::ErrorCode::InvalidDocument);
        let missing = dir.join("missing.png");
        let error = import_picked(&files, &store, || Some(FilePath::Path(missing)))
            .err()
            .unwrap();
        assert_eq!(error.code, tepst_model::ErrorCode::Io);
        // ダイアログのキャンセルは、失敗ではなく None
        assert_eq!(import_picked(&files, &store, || None).unwrap(), None);
        // 覚えのない置き場では、ダイアログを出さない
        let error = import_picked(&files, "unknown", || panic!("ダイアログを出した"))
            .err()
            .unwrap();
        assert_eq!(error.code, tepst_model::ErrorCode::Internal);
        let recent = RecentFilesStore::new(&dir.join("recent"));
        let document = || {
            tepst_model::load(include_str!(
                "../../../../fixtures/documents/paragraph-en.json"
            ))
            .unwrap()
        };
        let error = save_document(&files, &recent, document(), "unknown", None, |_| {
            panic!("ダイアログを出した")
        })
        .err()
        .unwrap();
        assert_eq!(error.code, tepst_model::ErrorCode::Internal);
        // 置き場があれば、ダイアログのキャンセルは None
        assert_eq!(
            save_document(&files, &recent, document(), &store, None, |_| None).unwrap(),
            None
        );
        // 失敗の後も使える
        assert!(import_bytes(&files, Some(&store), PNG).is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    // #490: 表示のための読み出しは、生のバイト列の末尾に形式の添字を足す
    #[test]
    fn read_asset_appends_the_media_type_index() {
        let dir = temp_dir("read-asset");
        let files = DocumentFiles::new(dir.join("work"));
        let store = files.create_asset_store().unwrap().id;
        for (data, media_type) in [
            (PNG, "image/png"),
            (
                include_bytes!("../../../../crates/tepst-native/tests/images/tiny.svg").as_slice(),
                "image/svg+xml",
            ),
        ] {
            let id = import_bytes(&files, Some(&store), data).unwrap().id;
            let read = read_asset(&files, &store, &id, None).unwrap();
            let (index, body) = read.split_last().unwrap();
            assert_eq!(body, data);
            assert_eq!(
                tepst_native::IMAGE_MEDIA_TYPES[usize::from(*index)],
                media_type
            );
        }
        let png = import_bytes(&files, Some(&store), PNG).unwrap().id;
        let other = files.create_asset_store().unwrap().id;
        for (store, id, code) in [
            ("unknown", png.as_str(), tepst_model::ErrorCode::Internal),
            (
                other.as_str(),
                png.as_str(),
                tepst_model::ErrorCode::AssetNotFound,
            ),
            (
                store.as_str(),
                "assets/../a.png",
                tepst_model::ErrorCode::AssetNotFound,
            ),
        ] {
            assert_eq!(
                read_asset(&files, store, id, None).err().unwrap().code,
                code,
                "{id}"
            );
        }
        files.remove_work_dirs();
        let error = read_asset(&files, &store, &png, None).err().unwrap();
        assert_eq!(error.code, tepst_model::ErrorCode::Internal);
        std::fs::remove_dir_all(dir).unwrap();
    }

    // #503: 印の操作は、形の誤った値を INTERNAL で断る
    #[test]
    fn set_assets_excluded_checks_the_values() {
        use serde_json::json;
        let dir = temp_dir("assets-excluded");
        let files = DocumentFiles::new(dir.join("work"));
        let store = files.create_asset_store().unwrap().id;
        assert!(set_assets_excluded(&files, json!(store), json!([]), json!(true)).is_ok());
        for (store_id, ids, excluded) in [
            (json!(null), json!([]), json!(true)),
            (json!(store), json!(null), json!(true)),
            (json!(store), json!("assets/a.png"), json!(true)),
            (json!(store), json!([1]), json!(true)),
            (json!(store), json!([]), json!(null)),
            (json!(store), json!([]), json!("true")),
            // 取り込んだ画像・開いたときに無かったものには付けない
            (json!(store), json!(["assets/a.png"]), json!(true)),
            (json!("unknown"), json!([]), json!(false)),
        ] {
            let error = set_assets_excluded(&files, store_id, ids.clone(), excluded)
                .err()
                .unwrap();
            assert_eq!(error.code, tepst_model::ErrorCode::Internal, "{ids}");
        }
        assert_eq!(files.list_assets(&store).unwrap(), []);
        std::fs::remove_dir_all(dir).unwrap();
    }

    // #555: 同じ名前の PDF は、トークンの `.tepst` の隣に書き、別の文書の PDF は確かめるまで変えない
    #[test]
    fn same_name_pdf_is_written_beside_the_document() {
        fn pdf(id: &str) -> Vec<u8> {
            format!("%PDF-1.7\ntrailer\n<</ID[({id})(x)]>>\n%%EOF").into_bytes()
        }
        fn options(file: &str, overwrite: bool) -> String {
            percent_encoding::utf8_percent_encode(
                &serde_json::json!({ "file": file, "overwrite": overwrite }).to_string(),
                percent_encoding::NON_ALPHANUMERIC,
            )
            .to_string()
        }
        let dir = temp_dir("same-name-pdf");
        let files = DocumentFiles::new(dir.join("work"));
        let store = files.create_asset_store().unwrap().id;
        let document = tepst_model::load(include_str!(
            "../../../../fixtures/documents/paragraph-en.json"
        ))
        .unwrap();
        let token = files
            .save_as(&dir.join("文書.tepst"), document, &store)
            .unwrap()
            .id;
        let target = dir.join("文書.pdf");

        let written = save_same_name_pdf(&files, Some(&options(&token, false)), &pdf("a")).unwrap();
        assert_eq!(
            written,
            SameNamePdfResult::Written {
                name: "文書.pdf".to_owned()
            }
        );
        let conflict =
            save_same_name_pdf(&files, Some(&options(&token, false)), &pdf("b")).unwrap();
        assert!(matches!(conflict, SameNamePdfResult::Conflict { .. }));
        assert_eq!(std::fs::read(&target).unwrap(), pdf("a"));
        save_same_name_pdf(&files, Some(&options(&token, true)), &pdf("b")).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), pdf("b"));

        // ヘッダが無い・形が違う・覚えのないトークン（置き場のトークンを含む）・PDF でない
        for (header, data) in [
            (None, pdf("a")),
            (Some("%FF".to_owned()), pdf("a")),
            (Some(options(&token, false).replace("false", "0")), pdf("a")),
            (Some(options("unknown", true)), pdf("a")),
            (Some(options(&store, true)), pdf("a")),
            (Some(options(&token, true)), b"text".to_vec()),
        ] {
            let error = save_same_name_pdf(&files, header.as_deref(), &data)
                .err()
                .unwrap();
            assert_eq!(error.code, tepst_model::ErrorCode::Internal, "{header:?}");
        }
        assert_eq!(std::fs::read(&target).unwrap(), pdf("b"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn file_handle_has_path_and_file_name() {
        let handle = file_handle(Path::new("dir/out.pdf"));
        assert_eq!(handle.id, "dir/out.pdf");
        assert_eq!(handle.name, "out.pdf");
    }

    #[test]
    fn close_guard_intercepts_only_when_guarded_and_not_allowed() {
        let guard = CloseGuard::default();
        assert!(!guard.should_intercept());

        guard.set_guarded(true);
        assert!(guard.should_intercept());

        guard.allow_next_close();
        assert!(!guard.should_intercept());
        // 1 回通した後は再び監視に戻る
        assert!(guard.should_intercept());

        guard.set_guarded(false);
        assert!(!guard.should_intercept());
    }
}
