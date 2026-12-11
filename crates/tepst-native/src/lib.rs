// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#16)

//! ネイティブ環境（Windows 版・Linux 版）専用の I/O。
//!
//! ファイル I/O・同梱フォントの読み込み・パッケージのダウンロード・Git 連携を担う。
//! 将来のモバイル展開を妨げないよう、クロスコンパイルできる依存を選ぶ。

#![forbid(unsafe_code)]

mod asset_import;
mod asset_store;
mod assets;
mod clock;
mod documents;
mod fonts;
mod id_source;
mod packages;
mod recent_files;
mod same_name_pdf;
mod settings;
mod timestamp;

pub use asset_import::{AssetImage, IMAGE_EXTENSIONS, IMAGE_MEDIA_TYPES};
pub use asset_store::{AssetStoreHandle, PickedAsset, StoredAsset};
pub use assets::WorkDirAssets;
pub use clock::SystemClock;
pub use documents::{
    DocumentFiles, FileHandle, OpenedFile, PACKAGE_EXTENSION, suggested_file_name,
};
pub use fonts::{BundledFonts, load_fonts};
pub use id_source::SystemIdSource;
pub use packages::PackageCache;
pub use recent_files::{RecentFile, RecentFilesStore};
pub use same_name_pdf::SameNamePdfResult;
pub use settings::{
    AppLocale, AppSettings, AppSettingsPatch, AppTheme, DefaultMathSyntax, SettingsStore, ViewMode,
};
pub use timestamp::now_rfc3339;

use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use tepst_model::{
    Document, DocumentFormat, OpenedDocument, TepstError, open_document, write_canonical,
};
use zip::CompressionMethod;
use zip::read::ZipArchive;
use zip::write::{SimpleFileOptions, ZipWriter};

const MIME_TYPE: &str = "application/vnd.tepst+zip";
const COPY_BUFFER_SIZE: usize = 64 * 1024;

/// パッケージの読み書きで守るサイズの上限。
///
/// 読み込みでは信用できない入力への防御、保存では「保存できたのに開けない」ファイルを作らないための
/// 上限として、同じ値を両方に使う。
#[derive(Debug, Clone, Copy)]
struct Limits {
    /// 1 エントリの展開後のサイズ。
    entry: u64,
    /// 全エントリの展開後のサイズの合計。
    total: u64,
}

const LIMITS: Limits = Limits {
    entry: 64 * 1024 * 1024,
    total: 256 * 1024 * 1024,
};

/// 読み込んだパッケージと、展開したアセットのディレクトリ。
#[derive(Debug)]
pub struct OpenedPackage {
    /// パッケージに入っていた文書と、外部ツールの検知の結果（05 §4.3・§4.4）。`id` は修復してある。
    pub opened: OpenedDocument,
    /// `assets/` を展開した作業ディレクトリ。
    pub asset_dir: PathBuf,
}

/// ZIP の中でのエントリの役割。
#[derive(Debug, Clone, PartialEq, Eq)]
enum EntryKind {
    /// `document.json`。
    Document,
    /// `assets/` の下のファイル。中身は `assets/` からの相対パス。
    Asset(PathBuf),
    /// 読み捨てるエントリ（`thumbnail.png`・`fonts/` の下・ディレクトリ）。
    Ignored,
}

/// バイト列をファイルに書き込む。ファイルが既にあれば上書きする。
///
/// # Errors
///
/// 書き込みに失敗したときは `TepstError::Io` を返す。
pub fn write_binary(path: &Path, data: &[u8]) -> Result<(), TepstError> {
    fs::write(path, data).map_err(|error| io_error(path, error))
}

/// `.tepst` パッケージを読み込み、指定した作業ディレクトリへアセットを展開する。
///
/// `work_dir` は呼び出し側が管理する場所であり、この関数はその中に `assets/` を作る。
/// `work_dir/assets` は存在しないか、空のディレクトリでなければならない（前の文書のアセットが
/// 混ざるのを防ぐ）。ZIP の全エントリを先に検査してから展開し、展開中に失敗したときは
/// 展開先の `assets/` を削除する（事前に空の `assets/` があった場合も含む）。
///
/// ZIP のパスは相対パスかつ `assets/` の下に限定し、展開サイズは実際に読んだバイト数で数える
/// （ヘッダの申告値は信用しない）。`thumbnail.png`・`fonts/` は読み捨てる。
///
/// `format` が [`DocumentFormat::Folder`] のときは未対応（Phase 5）としてエラーを返す。
///
/// # Errors
///
/// ZIP の形式・先頭の `mimetype`・パス・サイズが不正な場合、または文書を読み込めない
/// 場合はエラーを返す。
pub fn open_package(
    path: &Path,
    work_dir: &Path,
    format: DocumentFormat,
) -> Result<OpenedPackage, TepstError> {
    open_package_with_limits(path, work_dir, format, LIMITS)
}

fn open_package_with_limits(
    path: &Path,
    work_dir: &Path,
    format: DocumentFormat,
    limits: Limits,
) -> Result<OpenedPackage, TepstError> {
    require_package_format(format)?;
    let file = File::open(path).map_err(|error| io_error(path, error))?;
    let mut archive = ZipArchive::new(file).map_err(|error| invalid_package(error.to_string()))?;
    check_mimetype(&mut archive)?;
    let plan = plan_entries(&mut archive, limits)?;

    let document_index = plan
        .iter()
        .find_map(|(index, kind)| (*kind == EntryKind::Document).then_some(*index))
        .ok_or_else(|| invalid_package("document.json がありません"))?;
    let mut total_size: u64 = 0;
    let mut document_bytes = Vec::new();
    {
        let mut entry = archive
            .by_index(document_index)
            .map_err(|error| invalid_package(error.to_string()))?;
        let declared = entry.size();
        let written = copy_limited(&mut entry, &mut document_bytes, limits, &mut total_size)
            .map_err(|error| copy_error(error, "document.json", limits))?;
        check_declared_size("document.json", declared, written)?;
    }
    let document_json = String::from_utf8(document_bytes)
        .map_err(|_| invalid_package("document.json は UTF-8 でなければなりません"))?;
    let opened = open_document(&document_json, format, &mut SystemIdSource)?;

    let asset_dir = work_dir.join("assets");
    prepare_asset_dir(&asset_dir)?;
    if let Err(error) = extract_assets(&mut archive, &plan, &asset_dir, limits, &mut total_size) {
        let _ = fs::remove_dir_all(&asset_dir);
        return Err(error);
    }
    Ok(OpenedPackage { opened, asset_dir })
}

/// 先頭エントリが、ファイルの先頭にある非圧縮の `mimetype` で、値が正しいことを確かめる。
fn check_mimetype(archive: &mut ZipArchive<File>) -> Result<(), TepstError> {
    if archive.is_empty() {
        return Err(invalid_package("ZIP が空です"));
    }
    let mut mimetype = archive
        .by_index(0)
        .map_err(|error| invalid_package(error.to_string()))?;
    let name = mimetype
        .name()
        .map_err(|error| invalid_package(error.to_string()))?
        .into_owned();
    if name != "mimetype"
        || mimetype.header_start() != 0
        || mimetype.compression() != CompressionMethod::Stored
        || mimetype.size() != MIME_TYPE.len() as u64
    {
        return Err(invalid_package(
            "先頭エントリは非圧縮の mimetype でなければなりません",
        ));
    }
    let mut data = Vec::new();
    mimetype
        .by_ref()
        .take(MIME_TYPE.len() as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|error| invalid_package(error.to_string()))?;
    if data != MIME_TYPE.as_bytes() {
        return Err(invalid_package("mimetype の値が正しくありません"));
    }
    Ok(())
}

/// `mimetype` 以外の全エントリの名前・種類・申告サイズを、展開の前に検査する。
fn plan_entries(
    archive: &mut ZipArchive<File>,
    limits: Limits,
) -> Result<Vec<(usize, EntryKind)>, TepstError> {
    // 大文字と小文字を区別しないファイルシステムでも同じファイルにならないよう、小文字にして比べる
    let mut names = HashSet::new();
    names.insert("mimetype".to_owned());
    let mut declared_total: u64 = 0;
    let mut plan = Vec::new();
    for index in 1..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|error| invalid_package(error.to_string()))?;
        let name = entry
            .name()
            .map_err(|error| invalid_package(error.to_string()))?
            .into_owned();
        let relative = safe_entry_path(&name)?;
        if !names.insert(relative.to_string_lossy().to_lowercase()) {
            return Err(invalid_package(format!(
                "ZIP に重複したエントリがあります: {name}"
            )));
        }
        if entry.is_symlink() {
            return Err(invalid_package(format!(
                "シンボリックリンクは使えません: {name}"
            )));
        }
        if entry.is_dir() {
            plan.push((index, EntryKind::Ignored));
            continue;
        }
        if entry.size() > limits.entry {
            return Err(invalid_package(format!("エントリが大きすぎます: {name}")));
        }
        declared_total = declared_total
            .checked_add(entry.size())
            .filter(|size| *size <= limits.total)
            .ok_or_else(|| invalid_package("ZIP 全体の展開サイズが大きすぎます"))?;
        plan.push((index, classify(&name, &relative)?));
    }
    Ok(plan)
}

fn classify(name: &str, relative: &Path) -> Result<EntryKind, TepstError> {
    if relative == Path::new("document.json") {
        Ok(EntryKind::Document)
    } else if let Ok(asset) = relative.strip_prefix("assets") {
        if asset.as_os_str().is_empty() {
            return Err(invalid_package("assets はファイルでなければなりません"));
        }
        Ok(EntryKind::Asset(asset.to_path_buf()))
    } else if relative == Path::new("thumbnail.png")
        || (relative.starts_with("fonts") && relative != Path::new("fonts"))
    {
        Ok(EntryKind::Ignored)
    } else {
        Err(invalid_package(format!("未対応のエントリです: {name}")))
    }
}

/// 展開先を、存在しないか空のディレクトリにしてから作る。
fn prepare_asset_dir(asset_dir: &Path) -> Result<(), TepstError> {
    match fs::symlink_metadata(asset_dir) {
        Ok(metadata) => {
            if !metadata.is_dir() {
                return Err(invalid_package(format!(
                    "展開先がディレクトリではありません: {}",
                    asset_dir.display()
                )));
            }
            let mut entries =
                fs::read_dir(asset_dir).map_err(|error| io_error(asset_dir, error))?;
            if entries.next().is_some() {
                return Err(invalid_package(format!(
                    "展開先が空ではありません: {}",
                    asset_dir.display()
                )));
            }
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(asset_dir).map_err(|error| io_error(asset_dir, error))
        }
        Err(error) => Err(io_error(asset_dir, error)),
    }
}

fn extract_assets(
    archive: &mut ZipArchive<File>,
    plan: &[(usize, EntryKind)],
    asset_dir: &Path,
    limits: Limits,
    total_size: &mut u64,
) -> Result<(), TepstError> {
    for (index, kind) in plan {
        let EntryKind::Asset(asset) = kind else {
            continue;
        };
        let mut entry = archive
            .by_index(*index)
            .map_err(|error| invalid_package(error.to_string()))?;
        let name = asset.to_string_lossy().into_owned();
        let destination = asset_dir.join(asset);
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).map_err(|error| io_error(parent, error))?;
        }
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .map_err(|error| io_error(&destination, error))?;
        let declared = entry.size();
        let written = copy_limited(&mut entry, &mut output, limits, total_size).map_err(
            |error| match error {
                CopyError::Write(error) => io_error(&destination, error),
                other => copy_error(other, &name, limits),
            },
        )?;
        check_declared_size(&name, declared, written)?;
    }
    Ok(())
}

/// `document.json` と `assets/` を ZIP パッケージとして保存する。
///
/// `asset_dir` が存在しなければ、アセットは 0 個として扱う。エントリは名前順に書くので、
/// 同じ入力からは同じ ZIP ができる。1 エントリ 64 MiB・合計 256 MiB を超えるときは、
/// 開けないファイルを作らないよう保存しない。
///
/// まず同じディレクトリの一時ファイルへ完全な ZIP を作り、`sync_all` してから保存先へ
/// `rename` で置き換える。そのため ZIP の生成中に失敗しても、既存の保存先は変更されない。
///
/// `meta.updatedAt` は文書にあるまま書く。保存の時刻は呼び出し側が入れてから渡すこと
/// （[`write_canonical`] の仕様）。`format` が [`DocumentFormat::Folder`] のときは未対応
/// （Phase 5）としてエラーを返す。
///
/// # Errors
///
/// 文書の正規化、アセットの読み込み、ZIP の生成または保存に失敗した場合にエラーを返す。
pub fn save_package(
    path: &Path,
    document: &Document,
    asset_dir: &Path,
    format: DocumentFormat,
) -> Result<(), TepstError> {
    let assets = collect_assets(asset_dir)?;
    save_package_with_limits(path, document, &assets, format, LIMITS, |_| Ok(()))
}

/// [`save_package`] と同じく保存し、置き換える直前に、書き終えた一時ファイルを `inspect` に渡す。
/// 書くアセットは、[`collect_assets`] が返す組（ZIP の名前とパス）から選んで渡す。
///
/// `inspect` が失敗したら置き換えず、保存先を変えない。保存後の指紋を、置き換えた後の保存先ではなく
/// 自分が書いたファイルから取るために使う（置き換え後の外部変更を基準に採らない。`docs/03_rust_engine.md` §5）。
pub(crate) fn save_package_inspecting<T>(
    path: &Path,
    document: &Document,
    assets: &[(String, PathBuf)],
    format: DocumentFormat,
    inspect: impl FnOnce(&Path) -> Result<T, TepstError>,
) -> Result<T, TepstError> {
    save_package_with_limits(path, document, assets, format, LIMITS, inspect)
}

fn save_package_with_limits<T>(
    path: &Path,
    document: &Document,
    assets: &[(String, PathBuf)],
    format: DocumentFormat,
    limits: Limits,
    inspect: impl FnOnce(&Path) -> Result<T, TepstError>,
) -> Result<T, TepstError> {
    require_package_format(format)?;
    let json = write_canonical(document, format)?;
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|error| io_error(parent, error))?;
    let temporary = temporary_path(path);
    let result = write_zip(&temporary, &json, assets, limits)
        .and_then(|()| inspect(&temporary))
        .and_then(|value| {
            fs::rename(&temporary, path)
                .map(|()| value)
                .map_err(|error| io_error(path, error))
        });
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn write_zip(
    temporary: &Path,
    json: &str,
    assets: &[(String, PathBuf)],
    limits: Limits,
) -> Result<(), TepstError> {
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(temporary)
        .map_err(|error| io_error(temporary, error))?;
    let mut writer = ZipWriter::new(file);
    writer
        .start_file(
            "mimetype",
            SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
        )
        .map_err(|error| invalid_package(error.to_string()))?;
    writer
        .write_all(MIME_TYPE.as_bytes())
        .map_err(|error| io_error(temporary, error))?;
    writer
        .start_file("document.json", SimpleFileOptions::default())
        .map_err(|error| invalid_package(error.to_string()))?;
    writer
        .write_all(json.as_bytes())
        .map_err(|error| io_error(temporary, error))?;
    let mut total_size = json.len() as u64;
    if total_size > limits.entry {
        return Err(invalid_package("document.json が大きすぎます"));
    }
    for (name, source) in assets {
        let mut input = File::open(source).map_err(|error| io_error(source, error))?;
        writer
            .start_file(name.as_str(), SimpleFileOptions::default())
            .map_err(|error| invalid_package(error.to_string()))?;
        copy_limited(&mut input, &mut writer, limits, &mut total_size).map_err(
            |error| match error {
                CopyError::Read(error) => io_error(source, error),
                CopyError::Write(error) => io_error(temporary, error),
                other => copy_error(other, name, limits),
            },
        )?;
    }
    let file = writer
        .finish()
        .map_err(|error| io_error(temporary, error))?;
    file.sync_all().map_err(|error| io_error(temporary, error))
}

/// `asset_dir` の下のファイルを、`assets/…` の ZIP 名とあわせて名前順に集める。
///
/// `asset_dir` が無ければ空を返す。シンボリックリンクなど、通常のファイルでもディレクトリでも
/// ないものはエラーにする（リンク先の外部ファイルがパッケージに入るのを防ぐ）。
fn collect_assets(asset_dir: &Path) -> Result<Vec<(String, PathBuf)>, TepstError> {
    match fs::symlink_metadata(asset_dir) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(io_error(asset_dir, error)),
    }
    let mut assets = Vec::new();
    collect_assets_in(asset_dir, asset_dir, &mut assets)?;
    assets.sort_by(|a, b| a.0.cmp(&b.0));
    check_asset_names(&assets)?;
    Ok(assets)
}

fn collect_assets_in(
    root: &Path,
    current: &Path,
    assets: &mut Vec<(String, PathBuf)>,
) -> Result<(), TepstError> {
    let entries = fs::read_dir(current).map_err(|error| io_error(current, error))?;
    for entry in entries {
        let entry = entry.map_err(|error| io_error(current, error))?;
        let path = entry.path();
        let file_type = entry.file_type().map_err(|error| io_error(&path, error))?;
        if file_type.is_dir() {
            collect_assets_in(root, &path, assets)?;
        } else if file_type.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|error| TepstError::Internal {
                    message: error.to_string(),
                })?;
            assets.push((zip_name(relative)?, path));
        } else {
            return Err(invalid_package(format!(
                "アセットは通常のファイルでなければなりません: {}",
                path.display()
            )));
        }
    }
    Ok(())
}

/// `assets/` からの相対パスを、`/` 区切りの ZIP のエントリ名にする。
fn zip_name(relative: &Path) -> Result<String, TepstError> {
    let mut name = String::from("assets");
    for component in relative.components() {
        let Component::Normal(part) = component else {
            return Err(invalid_package(format!(
                "アセットのパスが正しくありません: {}",
                relative.display()
            )));
        };
        let part = part.to_str().ok_or_else(|| {
            invalid_package(format!(
                "アセットの名前は UTF-8 でなければなりません: {}",
                relative.display()
            ))
        })?;
        name.push('/');
        name.push_str(part);
    }
    Ok(name)
}

/// ZIP のエントリ名を検査して、相対パスにする。
///
/// 区切りは `/` だけを認める。すべての成分は普通の名前でなければならず、`..`・`.`・
/// 空の成分・`\`・`:`（Windows のドライブ指定）を含むものは拒否する。`Path` の解析に任せず
/// 成分ごとに調べるのは、解析が OS ごとに違うため。Windows では `assets/C:\x` の `C:\x` が
/// 先頭でないので `Prefix` と認識されず、`join` が展開先を捨てて外に書けてしまう。
pub(crate) fn safe_entry_path(name: &str) -> Result<PathBuf, TepstError> {
    let trimmed = name.strip_suffix('/').unwrap_or(name);
    let dangerous = || invalid_package(format!("危険なパスのエントリです: {name}"));
    if trimmed.is_empty() {
        return Err(dangerous());
    }
    let mut path = PathBuf::new();
    for part in trimmed.split('/') {
        if !is_portable_component(part) {
            return Err(dangerous());
        }
        path.push(part);
    }
    // 上の検査を通っても、OS が普通の名前以外に解釈するものが残っていないことを確かめる
    if path
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(dangerous());
    }
    Ok(path)
}

/// Windows でも Linux でも、同じ名前のファイルとして作れる単一成分かどうか。
///
/// `..`・`.`・空、`/`・Windows で使えない文字（`\ : * ? " < > |` と制御文字）、末尾の `.` や空白
/// （Windows が黙って落とす）、予約された名前（`CON`・`NUL`・`COM1` など。拡張子が付いていても
/// 同じ）を拒否する。
pub(crate) fn is_portable_component(part: &str) -> bool {
    const INVALID: [char; 9] = ['/', '\\', ':', '*', '?', '"', '<', '>', '|'];
    const RESERVED: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];
    if part.is_empty() || part == "." || part == ".." {
        return false;
    }
    if part.contains(INVALID) || part.chars().any(char::is_control) {
        return false;
    }
    if part.ends_with(['.', ' ']) {
        return false;
    }
    let stem = part
        .split('.')
        .next()
        .unwrap_or(part)
        .trim_end()
        .to_uppercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix)
            .is_some_and(|rest| matches!(rest, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"))
    };
    !(RESERVED.contains(&stem.as_str()) || numbered("COM") || numbered("LPT"))
}

/// 保存するアセットの名前が、`open_package` で開ける名前かどうかを確かめる。
///
/// 読み込みと同じ検査（[`safe_entry_path`]）と、大文字小文字を除いた重複の検査を行う。
fn check_asset_names(assets: &[(String, PathBuf)]) -> Result<(), TepstError> {
    let mut names = HashSet::new();
    for (name, _) in assets {
        let relative = safe_entry_path(name)?;
        if !names.insert(relative.to_string_lossy().to_lowercase()) {
            return Err(invalid_package(format!(
                "大文字と小文字だけが違うアセットがあります: {name}"
            )));
        }
    }
    Ok(())
}

fn require_package_format(format: DocumentFormat) -> Result<(), TepstError> {
    match format {
        DocumentFormat::Package => Ok(()),
        DocumentFormat::Folder => Err(TepstError::Internal {
            message: "フォルダ形式の入出力はまだ対応していません（Phase 5）".to_owned(),
        }),
    }
}

/// [`copy_limited`] の失敗。
#[derive(Debug)]
enum CopyError {
    Read(std::io::Error),
    Write(std::io::Error),
    EntryTooLarge,
    TotalTooLarge,
}

/// `reader` から `writer` へ、実際に読んだバイト数を数えながらコピーする。
///
/// 1 エントリの上限と、`total` に足し込む合計の上限を超えたら、その場で止める。
/// 戻り値は、このエントリで読んだバイト数。
fn copy_limited(
    reader: &mut impl Read,
    writer: &mut impl Write,
    limits: Limits,
    total: &mut u64,
) -> Result<u64, CopyError> {
    let mut buffer = vec![0_u8; COPY_BUFFER_SIZE];
    let mut written: u64 = 0;
    loop {
        let read = reader.read(&mut buffer).map_err(CopyError::Read)?;
        if read == 0 {
            return Ok(written);
        }
        let count = read as u64;
        written += count;
        if written > limits.entry {
            return Err(CopyError::EntryTooLarge);
        }
        *total += count;
        if *total > limits.total {
            return Err(CopyError::TotalTooLarge);
        }
        writer
            .write_all(&buffer[..read])
            .map_err(CopyError::Write)?;
    }
}

/// [`CopyError`] を `TepstError` にする。読み込み側の失敗は ZIP の中身が壊れていること
/// （CRC の不一致など）を表すので、`Io` ではなく `InvalidDocument` にする。
fn copy_error(error: CopyError, name: &str, limits: Limits) -> TepstError {
    match error {
        CopyError::Read(error) => invalid_package(format!("{name} を読み込めません: {error}")),
        CopyError::Write(error) => TepstError::Io {
            message: format!("{name}: {error}"),
        },
        CopyError::EntryTooLarge => invalid_package(format!(
            "エントリが大きすぎます（上限 {} バイト）: {name}",
            limits.entry
        )),
        CopyError::TotalTooLarge => invalid_package(format!(
            "ZIP 全体の展開サイズが大きすぎます（上限 {} バイト）",
            limits.total
        )),
    }
}

fn check_declared_size(name: &str, declared: u64, actual: u64) -> Result<(), TepstError> {
    if declared == actual {
        Ok(())
    } else {
        Err(invalid_package(format!(
            "{name} の実際のサイズ（{actual}）が申告（{declared}）と一致しません"
        )))
    }
}

fn temporary_path(path: &Path) -> PathBuf {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_nanos());
    let mut random = [0_u8; 8];
    let random_hex = if getrandom::fill(&mut random).is_ok() {
        u64::from_ne_bytes(random)
    } else {
        0
    };
    let name = path
        .file_name()
        .map_or_else(String::new, |name| name.to_string_lossy().into_owned());
    path.with_file_name(format!(
        ".{name}.tmp-{}-{nonce}-{random_hex:016x}",
        std::process::id()
    ))
}

fn invalid_package(message: impl Into<String>) -> TepstError {
    TepstError::InvalidDocument {
        message: format!("パッケージが正しくありません: {}", message.into()),
    }
}

fn io_error(path: &Path, error: impl std::fmt::Display) -> TepstError {
    TepstError::Io {
        message: format!("{}: {error}", path.display()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    use tepst_model::{CanonicalMatch, IdSource, generate_block_id, load};

    const DOCUMENT_JSON: &str = include_str!("../../tepst-model/tests/fixtures/v1/paragraph.json");
    /// 小さい上限。`DOCUMENT_JSON` はこれより十分小さい。
    const SMALL: Limits = Limits {
        entry: 4096,
        total: 6000,
    };

    /// 決まった時刻と乱数を返す `id` の生成器。テストの文書の `id` を、毎回同じ印のある UUID にする。
    struct FixedIdSource;

    impl IdSource for FixedIdSource {
        fn unix_millis(&mut self) -> u64 {
            1_700_000_000_000
        }

        fn fill_random(&mut self, bytes: &mut [u8]) -> Result<(), TepstError> {
            bytes.fill(0x5a);
            Ok(())
        }
    }

    /// 開いても ID が変わらないテスト文書。ブロックの `id` に印を入れ、永続 ID も持たせる。
    pub(crate) fn marked_document_json() -> String {
        let id = generate_block_id(&mut FixedIdSource).unwrap();
        let text = DOCUMENT_JSON.replace("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d", &id);
        let mut doc = load(&text).unwrap();
        doc.meta.doc_id = Some(tepst_model::DocumentId::from_random_bytes([1; 16]));
        write_canonical(&doc, DocumentFormat::Package).unwrap()
    }

    fn document() -> Document {
        load(&marked_document_json()).unwrap()
    }

    fn temp_dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("tepst-native-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn save(path: &Path, assets: &Path) -> Result<(), TepstError> {
        save_package(path, &document(), assets, DocumentFormat::Package)
    }

    fn open(path: &Path, work: &Path) -> Result<OpenedPackage, TepstError> {
        open_package(path, work, DocumentFormat::Package)
    }

    fn open_small(path: &Path, work: &Path, limits: Limits) -> Result<OpenedPackage, TepstError> {
        open_package_with_limits(path, work, DocumentFormat::Package, limits)
    }

    /// 先頭の `mimetype` と `document.json` の後に、`entries` を順に並べた ZIP を作る。
    fn make_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let mut writer = ZipWriter::new(File::create(path).unwrap());
        writer
            .start_file(
                "mimetype",
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(MIME_TYPE.as_bytes()).unwrap();
        writer
            .start_file("document.json", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(DOCUMENT_JSON.as_bytes()).unwrap();
        for (name, data) in entries {
            writer
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }

    /// 開いた結果が失敗で、作業ディレクトリに `assets/` が残っていないこと。
    fn assert_rejected(path: &Path, work: &Path) {
        let error = open(path, work).unwrap_err();
        assert!(
            matches!(error, TepstError::InvalidDocument { .. }),
            "{error:?}"
        );
        assert!(!work.join("assets").exists());
    }

    fn zip_entry_names(path: &Path) -> Vec<String> {
        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        (0..archive.len())
            .map(|index| {
                archive
                    .by_index(index)
                    .unwrap()
                    .name()
                    .unwrap()
                    .into_owned()
            })
            .collect()
    }

    #[test]
    fn saves_and_opens_package_with_asset() {
        let dir = temp_dir("package");
        let assets = dir.join("source-assets");
        fs::create_dir_all(assets.join("nested")).unwrap();
        fs::write(assets.join("nested/image.png"), b"image").unwrap();
        let package = dir.join("document.tepst");
        save(&package, &assets).unwrap();

        let opened = open(&package, &dir.join("work")).unwrap();
        assert_eq!(opened.opened.document, document());
        assert_eq!(
            fs::read(opened.asset_dir.join("nested/image.png")).unwrap(),
            b"image"
        );
        let mut archive = ZipArchive::new(File::open(&package).unwrap()).unwrap();
        let first = archive.by_index(0).unwrap();
        assert_eq!(first.name().unwrap(), "mimetype");
        assert_eq!(first.compression(), CompressionMethod::Stored);
        assert_eq!(first.header_start(), 0);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn saves_without_asset_dir() {
        let dir = temp_dir("no-assets");
        let package = dir.join("document.tepst");
        save(&package, &dir.join("missing")).unwrap();
        assert_eq!(
            zip_entry_names(&package),
            ["mimetype".to_owned(), "document.json".to_owned()]
        );
        let opened = open(&package, &dir.join("work")).unwrap();
        assert_eq!(opened.opened.document, document());
        fs::remove_dir_all(dir).unwrap();
    }

    // 05 §4.3・§4.4: 開くと `id` を検査・修復し、外部ツールの検知の結果を返す
    #[test]
    fn reports_external_tool_signs_and_repairs_ids() {
        let dir = temp_dir("signs");
        let saved = dir.join("saved.tepst");
        save(&saved, &dir.join("missing")).unwrap();
        let opened = open(&saved, &dir.join("work-saved")).unwrap();
        assert!(!opened.opened.signs.detected);
        assert_eq!(opened.opened.signs.canonical, CanonicalMatch::Matched);

        // 印のない UUID を持つ文書（外部ツールが書いたもの）
        let foreign = dir.join("foreign.tepst");
        make_zip(&foreign, &[]);
        let opened = open(&foreign, &dir.join("work-foreign")).unwrap();
        let signs = opened.opened.signs;
        assert!(signs.detected);
        assert_eq!(signs.unmarked_ids, 1);
        assert_eq!(signs.canonical, CanonicalMatch::Mismatched);
        let tepst_model::BlockNode::Paragraph(paragraph) = &opened.opened.document.body[0] else {
            panic!("段落のはず");
        };
        assert_ne!(paragraph.id, "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn saves_entries_in_name_order_and_deterministically() {
        let dir = temp_dir("order");
        let assets = dir.join("assets-src");
        fs::create_dir_all(assets.join("b")).unwrap();
        fs::write(assets.join("z.png"), b"z").unwrap();
        fs::write(assets.join("b/a.png"), b"second").unwrap();
        fs::write(assets.join("a.png"), b"a").unwrap();
        let first = dir.join("first.tepst");
        let second = dir.join("second.tepst");
        save(&first, &assets).unwrap();
        save(&second, &assets).unwrap();
        assert_eq!(
            zip_entry_names(&first),
            [
                "mimetype",
                "document.json",
                "assets/a.png",
                "assets/b/a.png",
                "assets/z.png"
            ]
        );
        assert_eq!(fs::read(&first).unwrap(), fs::read(&second).unwrap());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_unsafe_entry_names() {
        let dir = temp_dir("unsafe");
        let absolute = format!("assets/{}", dir.join("escaped.txt").display());
        let names = [
            "../escape",
            "assets/../escape",
            "/absolute",
            "assets//double",
            "assets/./dot.png",
            "assets/C:/drive.png",
            r"assets/C:\drive.png",
            r"assets\backslash.png",
            "assets/NUL",
            "assets/nul.txt",
            "assets/COM1.png",
            "assets/trailing-dot.",
            "assets/trailing-space ",
            "assets/star*.png",
            absolute.as_str(),
        ];
        for name in names {
            let path = dir.join("unsafe.tepst");
            make_zip(&path, &[(name, b"no")]);
            let work = dir.join("work");
            assert_rejected(&path, &work);
            assert!(!dir.join("escape").exists(), "{name}");
            assert!(!dir.join("escaped.txt").exists(), "{name}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_saving_assets_that_cannot_be_opened() {
        let asset = |name: &str| (name.to_owned(), PathBuf::from(name));
        assert!(check_asset_names(&[asset("assets/a.png"), asset("assets/b/c.png")]).is_ok());
        assert!(check_asset_names(&[asset("assets/a:b.png")]).is_err());
        assert!(check_asset_names(&[asset("assets/a\\b.png")]).is_err());
        assert!(check_asset_names(&[asset("assets/NUL")]).is_err());
        assert!(check_asset_names(&[asset("assets/a.png"), asset("assets/A.PNG")]).is_err());
    }

    #[test]
    fn rejects_duplicate_entries_ignoring_case() {
        let dir = temp_dir("duplicate");
        let path = dir.join("duplicate.tepst");
        make_zip(&path, &[("assets/a.png", b"1"), ("assets/A.PNG", b"2")]);
        assert_rejected(&path, &dir.join("work"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_unsupported_entries() {
        let dir = temp_dir("unsupported");
        let path = dir.join("unsupported.tepst");
        make_zip(&path, &[("extra.txt", b"x")]);
        assert_rejected(&path, &dir.join("work"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn ignores_thumbnail_and_fonts() {
        let dir = temp_dir("ignored");
        let path = dir.join("ignored.tepst");
        make_zip(
            &path,
            &[("thumbnail.png", b"png"), ("fonts/a.ttf", b"font")],
        );
        let opened = open(&path, &dir.join("work")).unwrap();
        assert_eq!(fs::read_dir(&opened.asset_dir).unwrap().count(), 0);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_symlink_entries() {
        let dir = temp_dir("symlink");
        let path = dir.join("symlink.tepst");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file(
                "mimetype",
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(MIME_TYPE.as_bytes()).unwrap();
        writer
            .start_file("document.json", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(DOCUMENT_JSON.as_bytes()).unwrap();
        writer
            .add_symlink("assets/link", "/etc/passwd", SimpleFileOptions::default())
            .unwrap();
        writer.finish().unwrap();
        assert_rejected(&path, &dir.join("work"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_declared_size_smaller_than_actual() {
        let dir = temp_dir("lied-size");
        let path = dir.join("lied.tepst");
        let data = vec![0_u8; 10_000];
        make_zip(&path, &[("assets/big.bin", data.as_slice())]);
        // 展開後サイズの申告値（ローカルヘッダと中央ディレクトリの 2 か所）を 10 に書き換える
        let mut bytes = fs::read(&path).unwrap();
        let pattern = 10_000_u32.to_le_bytes();
        let mut patched = 0;
        for index in 0..bytes.len() - 4 {
            if bytes[index..index + 4] == pattern {
                bytes[index..index + 4].copy_from_slice(&10_u32.to_le_bytes());
                patched += 1;
            }
        }
        assert_eq!(patched, 2);
        fs::write(&path, bytes).unwrap();
        let work = dir.join("work");
        // 申告値は上限以内なので、実際に読んだバイト数で止まる／食い違いを検出する
        let limits = Limits {
            entry: 1000,
            total: 6000,
        };
        let error = open_small(&path, &work, limits).unwrap_err();
        assert!(
            matches!(error, TepstError::InvalidDocument { .. }),
            "{error:?}"
        );
        assert!(!work.join("assets").exists());
        // 上限が十分大きくても、申告と実際のサイズの食い違いは拒否する
        assert_rejected(&path, &work);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_entries_over_limits() {
        let dir = temp_dir("limits");
        let big = vec![0_u8; 1001];
        let path = dir.join("entry.tepst");
        make_zip(&path, &[("assets/big.bin", big.as_slice())]);
        let limits = Limits {
            entry: 1000,
            total: 6000,
        };
        let work = dir.join("work-entry");
        assert!(open_small(&path, &work, limits).is_err());
        assert!(!work.join("assets").exists());

        let half = vec![0_u8; 900];
        let path = dir.join("total.tepst");
        make_zip(
            &path,
            &[
                ("assets/a.bin", half.as_slice()),
                ("assets/b.bin", half.as_slice()),
            ],
        );
        let limits = Limits {
            entry: 1000,
            total: 1500,
        };
        let work = dir.join("work-total");
        assert!(open_small(&path, &work, limits).is_err());
        assert!(!work.join("assets").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_invalid_mimetype() {
        let dir = temp_dir("mimetype");
        let work = dir.join("work");

        // 先頭が mimetype でない
        let path = dir.join("not-first.tepst");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file("document.json", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(DOCUMENT_JSON.as_bytes()).unwrap();
        writer
            .start_file(
                "mimetype",
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(MIME_TYPE.as_bytes()).unwrap();
        writer.finish().unwrap();
        assert_rejected(&path, &work);

        // 圧縮されている
        let path = dir.join("compressed.tepst");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file("mimetype", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(MIME_TYPE.as_bytes()).unwrap();
        writer.finish().unwrap();
        assert_rejected(&path, &work);

        // 値が違う（長さは同じ）
        let path = dir.join("wrong-value.tepst");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        writer
            .start_file(
                "mimetype",
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )
            .unwrap();
        writer
            .write_all("x".repeat(MIME_TYPE.len()).as_bytes())
            .unwrap();
        writer.finish().unwrap();
        assert_rejected(&path, &work);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_non_empty_asset_dir_without_touching_it() {
        let dir = temp_dir("non-empty");
        let path = dir.join("document.tepst");
        save(&path, &dir.join("missing")).unwrap();
        let work = dir.join("work");
        fs::create_dir_all(work.join("assets")).unwrap();
        fs::write(work.join("assets/old.png"), b"old").unwrap();
        assert!(open(&path, &work).is_err());
        assert_eq!(fs::read(work.join("assets/old.png")).unwrap(), b"old");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn keeps_original_and_leaves_no_temporary_file_when_save_fails() {
        let dir = temp_dir("atomic");
        let path = dir.join("document.tepst");
        fs::write(&path, b"original").unwrap();
        let assets = dir.join("assets-src");
        fs::create_dir_all(&assets).unwrap();
        fs::write(assets.join("big.bin"), vec![0_u8; 5000]).unwrap();
        let error = save_package_with_limits(
            &path,
            &document(),
            &collect_assets(&assets).unwrap(),
            DocumentFormat::Package,
            SMALL,
            |_| Ok(()),
        )
        .unwrap_err();
        assert!(
            matches!(error, TepstError::InvalidDocument { .. }),
            "{error:?}"
        );
        assert_eq!(fs::read(&path).unwrap(), b"original");
        let names: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names.len(), 2, "{names:?}"); // document.tepst と assets-src だけ
        fs::remove_dir_all(dir).unwrap();
    }

    // #257: 置き換える前の検査が失敗したら、保存先を変えず、一時ファイルも残さない
    #[test]
    fn keeps_original_when_the_inspection_before_rename_fails() {
        let dir = temp_dir("inspect-fails");
        let path = dir.join("document.tepst");
        fs::write(&path, b"original").unwrap();
        let mut inspected = None;
        let error = save_package_inspecting(
            &path,
            &document(),
            &[],
            DocumentFormat::Package,
            |temporary| {
                // 書き終えた一時ファイルが渡る
                inspected = Some(fs::read(temporary).unwrap());
                Err::<(), _>(TepstError::Io {
                    message: "検査の失敗".to_owned(),
                })
            },
        )
        .unwrap_err();
        assert!(
            matches!(&error, TepstError::Io { message } if message == "検査の失敗"),
            "{error:?}"
        );
        assert!(inspected.unwrap().starts_with(b"PK"));
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_saving_package_that_cannot_be_opened() {
        let dir = temp_dir("save-total");
        let assets = dir.join("assets-src");
        fs::create_dir_all(&assets).unwrap();
        fs::write(assets.join("a.bin"), vec![0_u8; 3000]).unwrap();
        fs::write(assets.join("b.bin"), vec![0_u8; 3000]).unwrap();
        let path = dir.join("document.tepst");
        assert!(
            save_package_with_limits(
                &path,
                &document(),
                &collect_assets(&assets).unwrap(),
                DocumentFormat::Package,
                SMALL,
                |_| Ok(())
            )
            .is_err()
        );
        assert!(!path.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn does_not_touch_neighbor_backup_file() {
        let dir = temp_dir("backup");
        let path = dir.join("report.tepst");
        save(&path, &dir.join("missing")).unwrap();
        fs::write(dir.join("report.backup"), b"user file").unwrap();
        save(&path, &dir.join("missing")).unwrap();
        assert_eq!(fs::read(dir.join("report.backup")).unwrap(), b"user file");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn folder_format_is_not_supported_yet() {
        let dir = temp_dir("folder");
        let path = dir.join("document.tepst");
        let error = save_package(
            &path,
            &document(),
            &dir.join("missing"),
            DocumentFormat::Folder,
        )
        .unwrap_err();
        assert!(matches!(error, TepstError::Internal { .. }));
        assert!(!path.exists());
        save(&path, &dir.join("missing")).unwrap();
        let error = open_package(&path, &dir.join("work"), DocumentFormat::Folder).unwrap_err();
        assert!(matches!(error, TepstError::Internal { .. }));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn writes_and_overwrites_file() {
        let dir = temp_dir("binary");
        let path = dir.join("out.pdf");
        write_binary(&path, b"first").unwrap();
        write_binary(&path, b"second").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"second");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_directory_is_io_error() {
        let path = std::env::temp_dir().join("tepst-native-missing-dir/out.pdf");
        let error = write_binary(&path, b"data").unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }));
    }
}
