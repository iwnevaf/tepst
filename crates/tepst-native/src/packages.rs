// 初版: Antigravity / Gemini 4 Neon / 2026-11-27 (#140)

//! `@preview` パッケージの取得・展開・ローカルキャッシュ（`docs/03_rust_engine.md` §3.2）。
//!
//! 呼び出し側（Tauri・Electron）から渡されたキャッシュディレクトリ `<cache_dir>/preview/<name>/<version>/`
//! を使い、無ければ Typst パッケージレジストリ（`https://packages.typst.org/preview/`）から同期的に
//! 取得して安全な一時ディレクトリへ展開し、原子的リネームでキャッシュへ配置する。

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use flate2::read::GzDecoder;
use tar::{Archive, EntryType};
use tepst_model::TepstError;
use tepst_render::{Bytes, PackageFiles, PackageManifest, PackageProvider, PackageSpec};
use ureq::Agent;
use ureq::tls::{Certificate, RootCerts, TlsConfig, TlsProvider};

const DEFAULT_REGISTRY_BASE_URL: &str = "https://packages.typst.org/preview";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const COPY_BUFFER_SIZE: usize = 64 * 1024;

/// パッケージのダウンロードと展開で守る上限（tar bomb / zip bomb 対策）。
const MAX_COMPRESSED_BYTES: u64 = 32 * 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = 32 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 128 * 1024 * 1024;
const MAX_ENTRIES: usize = 4096;

#[derive(Clone, Copy)]
struct ExtractLimits {
    decompressed_bytes: u64,
    entry_bytes: u64,
    entries: usize,
}

const DEFAULT_EXTRACT_LIMITS: ExtractLimits = ExtractLimits {
    decompressed_bytes: MAX_TOTAL_BYTES,
    entry_bytes: MAX_ENTRY_BYTES,
    entries: MAX_ENTRIES,
};

/// デスクトップ版の `@preview` パッケージキャッシュ・ダウンローダ（03 §3.2）。
///
/// キャッシュディレクトリは呼び出し側が渡し、この型自身は OS の標準ディレクトリを探さない（02 §7.2 の 1）。
#[derive(Debug)]
pub struct PackageCache {
    cache_dir: PathBuf,
    base_url: String,
    https_only: bool,
    agent: Mutex<Option<Agent>>,
    in_flight: Mutex<HashMap<PackageSpec, Arc<Mutex<()>>>>,
}

impl PackageCache {
    /// `cache_dir` 配下にパッケージを保存する `PackageCache` を作る。
    #[must_use]
    pub fn new(cache_dir: PathBuf) -> Self {
        Self::with_base_url(cache_dir, DEFAULT_REGISTRY_BASE_URL)
    }

    /// ダウンロード元のベース URL を指定して作る（主にテスト用）。
    #[must_use]
    pub fn with_base_url(cache_dir: PathBuf, base_url: impl Into<String>) -> Self {
        let base_url = base_url.into().trim_end_matches('/').to_owned();
        let https_only = base_url.starts_with("https://");
        Self {
            cache_dir,
            base_url,
            https_only,
            agent: Mutex::new(None),
            in_flight: Mutex::new(HashMap::new()),
        }
    }

    #[cfg(test)]
    fn with_https_only(mut self, https_only: bool) -> Self {
        self.https_only = https_only;
        self
    }

    fn package_dir(&self, spec: &PackageSpec) -> PathBuf {
        self.cache_dir
            .join("preview")
            .join(spec.name.as_str())
            .join(spec.version.to_string())
    }

    fn lock_for(&self, spec: &PackageSpec) -> Arc<Mutex<()>> {
        let mut table = self
            .in_flight
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        Arc::clone(
            table
                .entry(spec.clone())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    fn http_agent(&self) -> Result<Agent, TepstError> {
        let mut guard = self.agent.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(agent) = guard.as_ref() {
            return Ok(agent.clone());
        }
        let agent = build_agent(self.https_only)?;
        *guard = Some(agent.clone());
        Ok(agent)
    }

    fn download(&self, spec: &PackageSpec) -> Result<Vec<u8>, TepstError> {
        let agent = self.http_agent().map_err(|error| match error {
            TepstError::Package { message, .. } => package_error(spec, message),
            other => package_error(spec, other.to_string()),
        })?;
        let url = format!("{}/{}-{}.tar.gz", self.base_url, spec.name, spec.version);
        let response = agent.get(&url).call().map_err(|error| match error {
            ureq::Error::StatusCode(404) => {
                package_error(spec, "レジストリにパッケージが見つかりません（HTTP 404）")
            }
            ureq::Error::StatusCode(code) => package_error(
                spec,
                format!("レジストリがエラーを返しました（HTTP {code}）"),
            ),
            other => package_error(spec, format!("パッケージをダウンロードできません: {other}")),
        })?;

        let mut reader = response
            .into_body()
            .into_reader()
            .take(MAX_COMPRESSED_BYTES + 1);
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).map_err(|error| {
            package_error(
                spec,
                format!("ダウンロードの読み込みに失敗しました: {error}"),
            )
        })?;
        if bytes.len() as u64 > MAX_COMPRESSED_BYTES {
            return Err(package_error(
                spec,
                format!("アーカイブが大きすぎます（上限 {MAX_COMPRESSED_BYTES} バイト）"),
            ));
        }
        Ok(bytes)
    }
}

impl PackageProvider for PackageCache {
    fn resolve(&self, spec: &PackageSpec) -> Result<PackageFiles, TepstError> {
        validate_spec(spec)?;
        let package_dir = self.package_dir(spec);

        // 正常なキャッシュに存在すればロックを取らずにそのまま読む
        if is_cached_package(&package_dir)
            && let Ok(files) = read_cached_dir(&package_dir, spec)
        {
            return Ok(files);
        }

        // 同じパッケージの並行ダウンロードを直列化する
        let pkg_lock = self.lock_for(spec);
        let _guard = pkg_lock.lock().unwrap_or_else(PoisonError::into_inner);
        if fs::symlink_metadata(&package_dir).is_ok() {
            if is_cached_package(&package_dir)
                && let Ok(files) = read_cached_dir(&package_dir, spec)
            {
                return Ok(files);
            }
            // 破損または不完全なキャッシュは取り除いて再取得する
            remove_cache_path(&package_dir, spec)?;
        }

        let archive_bytes = self.download(spec)?;
        let parent = package_dir
            .parent()
            .ok_or_else(|| package_error(spec, "キャッシュの保存先を作成できません"))?;
        fs::create_dir_all(parent).map_err(|error| {
            package_error(
                spec,
                format!("キャッシュディレクトリを作成できません: {error}"),
            )
        })?;

        let temp_dir = temporary_dir(parent, spec);
        fs::create_dir_all(&temp_dir).map_err(|error| {
            package_error(spec, format!("一時ディレクトリを作成できません: {error}"))
        })?;

        let extract_result =
            extract_archive_with_limits(&archive_bytes, &temp_dir, spec, DEFAULT_EXTRACT_LIMITS);
        if let Err(error) = extract_result {
            let _ = fs::remove_dir_all(&temp_dir);
            return Err(error);
        }

        if let Err(rename_error) = fs::rename(&temp_dir, &package_dir) {
            let _ = fs::remove_dir_all(&temp_dir);
            // 別プロセスが先に配置した可能性があるため、検証済みのキャッシュが揃っていればそちらを使う
            if is_cached_package(&package_dir)
                && let Ok(files) = read_cached_dir(&package_dir, spec)
            {
                return Ok(files);
            }
            return Err(package_error(
                spec,
                format!("キャッシュの配置に失敗しました: {rename_error}"),
            ));
        }

        read_cached_dir(&package_dir, spec)
    }
}

fn validate_spec(spec: &PackageSpec) -> Result<(), TepstError> {
    if spec.namespace != "preview" {
        return Err(package_error(
            spec,
            format!(
                "@{namespace} 名前空間には対応していません（@preview のみ対応）",
                namespace = spec.namespace
            ),
        ));
    }
    if !crate::is_portable_component(spec.name.as_str()) {
        return Err(package_error(spec, "パッケージ名が不正です"));
    }
    Ok(())
}

fn build_agent(https_only: bool) -> Result<Agent, TepstError> {
    let cert_result = rustls_native_certs::load_native_certs();
    if cert_result.certs.is_empty() {
        let reason = cert_result
            .errors
            .first()
            .map_or_else(|| "証明書が見つかりません".to_owned(), ToString::to_string);
        return Err(TepstError::Package {
            spec: String::new(),
            message: format!("OS のルート証明書を読み込めません: {reason}"),
        });
    }
    let certs: Vec<Certificate<'static>> = cert_result
        .certs
        .into_iter()
        .map(|der| Certificate::from_der(der.as_ref()).to_owned())
        .collect();
    let tls_config = TlsConfig::builder()
        .provider(TlsProvider::Rustls)
        .root_certs(RootCerts::new_with_certs(&certs))
        .build();
    let config = Agent::config_builder()
        .https_only(https_only)
        .timeout_connect(Some(CONNECT_TIMEOUT))
        .timeout_global(Some(REQUEST_TIMEOUT))
        .user_agent(format!("tepst/{}", env!("CARGO_PKG_VERSION")))
        .tls_config(tls_config)
        .build();
    Ok(Agent::new_with_config(config))
}

fn is_cached_package(package_dir: &Path) -> bool {
    matches!(
        fs::symlink_metadata(package_dir.join("typst.toml")),
        Ok(metadata) if metadata.is_file()
    )
}

fn remove_cache_path(path: &Path, spec: &PackageSpec) -> Result<(), TepstError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(package_error(
                spec,
                format!("破損したキャッシュを確認できません: {error}"),
            ));
        }
    };
    let result = if meta.file_type().is_dir() && !meta.file_type().is_symlink() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    };
    result.map_err(|error| {
        package_error(spec, format!("破損したキャッシュを削除できません: {error}"))
    })
}

struct LimitedDecompress<R> {
    inner: R,
    read: u64,
    limit: u64,
    exceeded: bool,
}

impl<R> LimitedDecompress<R> {
    fn new(inner: R, limit: u64) -> Self {
        Self {
            inner,
            read: 0,
            limit,
            exceeded: false,
        }
    }
}

impl<R: Read> Read for LimitedDecompress<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let count = self.inner.read(buf)?;
        if count == 0 {
            return Ok(0);
        }
        let next = self.read.saturating_add(count as u64);
        if next > self.limit {
            self.exceeded = true;
            return Err(std::io::Error::new(
                ErrorKind::InvalidData,
                "decompressed size limit exceeded",
            ));
        }
        self.read = next;
        Ok(count)
    }
}

fn decompress_limit_error(spec: &PackageSpec, limit: u64) -> TepstError {
    package_error(
        spec,
        format!("展開後の合計サイズが上限（{limit} バイト）を超えています"),
    )
}

fn extract_archive_with_limits(
    archive_bytes: &[u8],
    dest_dir: &Path,
    spec: &PackageSpec,
    limits: ExtractLimits,
) -> Result<(), TepstError> {
    let mut limited_gz =
        LimitedDecompress::new(GzDecoder::new(archive_bytes), limits.decompressed_bytes);

    {
        let mut archive = Archive::new(&mut limited_gz);
        let entries = archive
            .entries()
            .map_err(|error| package_error(spec, format!("tar アーカイブを開けません: {error}")))?;

        let mut seen_names = HashSet::new();
        let mut entry_count: usize = 0;

        for entry in entries {
            entry_count += 1;
            if entry_count > limits.entries {
                return Err(package_error(
                    spec,
                    format!(
                        "アーカイブ内のエントリ数が上限（{}）を超えています",
                        limits.entries
                    ),
                ));
            }
            let mut entry = entry.map_err(|error| {
                package_error(spec, format!("tar エントリを読めません: {error}"))
            })?;
            extract_entry(
                &mut entry,
                &mut seen_names,
                dest_dir,
                spec,
                limits.entry_bytes,
            )?;
        }
    }
    if limited_gz.exceeded {
        return Err(decompress_limit_error(spec, limits.decompressed_bytes));
    }

    drain_gzip_eof(&mut limited_gz, spec, limits.decompressed_bytes)?;

    let manifest_bytes =
        read_manifest_file(&dest_dir.join("typst.toml"), limits.entry_bytes, spec)?;
    validate_manifest_and_entrypoint(&manifest_bytes, spec, |entrypoint| {
        matches!(
            fs::symlink_metadata(dest_dir.join(entrypoint)),
            Ok(meta) if meta.is_file()
        )
    })?;
    Ok(())
}

fn extract_entry<R: Read>(
    entry: &mut tar::Entry<'_, R>,
    seen_names: &mut HashSet<String>,
    dest_dir: &Path,
    spec: &PackageSpec,
    max_entry_bytes: u64,
) -> Result<(), TepstError> {
    let entry_type = entry.header().entry_type();
    let raw_path = entry
        .path()
        .map_err(|error| package_error(spec, format!("エントリのパスが不正です: {error}")))?;
    let raw_str = raw_path
        .to_str()
        .ok_or_else(|| package_error(spec, "エントリのパスが UTF-8 ではありません"))?
        .to_owned();

    let trimmed = strip_leading_dot_slash(&raw_str);
    if trimmed.is_empty() || trimmed == "." {
        if entry_type == EntryType::Directory {
            return Ok(());
        }
        return Err(package_error(spec, "ルート直下の不正なエントリです"));
    }

    let clean_name = trimmed.trim_end_matches('/');
    if clean_name.is_empty() {
        return Err(package_error(
            spec,
            format!("危険なパスのエントリです: {raw_str}"),
        ));
    }

    let relative = crate::safe_entry_path(clean_name)
        .map_err(|_| package_error(spec, format!("危険なパスのエントリです: {raw_str}")))?;

    match entry_type {
        EntryType::Directory => {
            // ディレクトリ自体のパス検証だけ行い、ファイル書き出し時に親ディレクトリを作る
            return Ok(());
        }
        EntryType::Regular | EntryType::Continuous => {}
        other => {
            return Err(package_error(
                spec,
                format!("未対応のファイル種別（{other:?}）です: {raw_str}"),
            ));
        }
    }

    if !seen_names.insert(relative.to_string_lossy().to_lowercase()) {
        return Err(package_error(
            spec,
            format!("アーカイブに重複したエントリがあります: {raw_str}"),
        ));
    }

    if entry.size() > max_entry_bytes {
        return Err(package_error(
            spec,
            format!("ファイルが大きすぎます（上限 {max_entry_bytes} バイト）: {raw_str}"),
        ));
    }

    let destination = dest_dir.join(&relative);
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            package_error(spec, format!("展開先ディレクトリを作れません: {error}"))
        })?;
    }

    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&destination)
        .map_err(|error| package_error(spec, format!("ファイルを作成できません: {error}")))?;
    copy_entry_limited(entry, &mut output, max_entry_bytes, spec, &raw_str)
}

fn drain_gzip_eof<R: Read>(
    limited_gz: &mut LimitedDecompress<R>,
    spec: &PackageSpec,
    max_decompressed_bytes: u64,
) -> Result<(), TepstError> {
    // tar の終端ブロックの後にある gzip 末尾（CRC32・ISIZE）や余剰データを終端まで検査する
    let mut drain_buf = vec![0_u8; COPY_BUFFER_SIZE];
    loop {
        match limited_gz.read(&mut drain_buf) {
            Ok(0) => return Ok(()),
            Ok(_) => {}
            Err(error) => {
                if limited_gz.exceeded {
                    return Err(decompress_limit_error(spec, max_decompressed_bytes));
                }
                return Err(package_error(
                    spec,
                    format!("gzip ストリームが破損しています: {error}"),
                ));
            }
        }
    }
}

fn read_manifest_file(
    manifest_path: &Path,
    max_entry_bytes: u64,
    spec: &PackageSpec,
) -> Result<Vec<u8>, TepstError> {
    let mut dummy_total = 0_u64;
    read_limited_file_with(
        manifest_path,
        max_entry_bytes,
        u64::MAX,
        spec,
        "typst.toml",
        &mut dummy_total,
    )
    .map_err(|_| package_error(spec, "パッケージに typst.toml が含まれていません"))
}

fn strip_leading_dot_slash(mut path: &str) -> &str {
    loop {
        if let Some(rest) = path.strip_prefix("./") {
            path = rest;
        } else {
            return path;
        }
    }
}

fn copy_entry_limited(
    reader: &mut impl Read,
    writer: &mut impl Write,
    max_entry_bytes: u64,
    spec: &PackageSpec,
    name: &str,
) -> Result<(), TepstError> {
    let mut buffer = vec![0_u8; COPY_BUFFER_SIZE];
    let mut entry_written: u64 = 0;
    loop {
        let read = reader.read(&mut buffer).map_err(|error| {
            package_error(spec, format!("{name} の展開に失敗しました: {error}"))
        })?;
        if read == 0 {
            return Ok(());
        }
        let count = read as u64;
        entry_written += count;
        if entry_written > max_entry_bytes {
            return Err(package_error(
                spec,
                format!("ファイルが大きすぎます（上限 {max_entry_bytes} バイト）: {name}"),
            ));
        }
        writer
            .write_all(&buffer[..read])
            .map_err(|error| package_error(spec, format!("{name} を書き込めません: {error}")))?;
    }
}

fn validate_manifest_and_entrypoint(
    manifest_bytes: &[u8],
    spec: &PackageSpec,
    has_file: impl FnOnce(&str) -> bool,
) -> Result<(), TepstError> {
    let text = std::str::from_utf8(manifest_bytes)
        .map_err(|_| package_error(spec, "typst.toml が UTF-8 ではありません"))?;
    let manifest: PackageManifest = toml::from_str(text)
        .map_err(|error| package_error(spec, format!("typst.toml の形式が不正です: {error}")))?;
    manifest
        .validate(spec)
        .map_err(|error| package_error(spec, format!("typst.toml が不正です: {error}")))?;
    let entrypoint_raw =
        strip_leading_dot_slash(manifest.package.entrypoint.trim_start_matches('/'));
    let relative = crate::safe_entry_path(entrypoint_raw).map_err(|_| {
        package_error(
            spec,
            format!(
                "typst.toml の entrypoint が不正です: {}",
                manifest.package.entrypoint
            ),
        )
    })?;
    let key = relative_key(&relative, spec)?;
    if !has_file(&key) {
        return Err(package_error(
            spec,
            format!("パッケージの entrypoint（{key}）が見つかりません"),
        ));
    }
    Ok(())
}

fn read_cached_dir(package_dir: &Path, spec: &PackageSpec) -> Result<PackageFiles, TepstError> {
    let meta = fs::symlink_metadata(package_dir)
        .map_err(|error| package_error(spec, format!("キャッシュを読めません: {error}")))?;
    if !meta.is_dir() {
        return Err(package_error(
            spec,
            "キャッシュのパスがディレクトリではありません",
        ));
    }

    let mut files = HashMap::new();
    let mut entry_count: usize = 0;
    let mut total_size: u64 = 0;
    collect_cached_files(
        package_dir,
        package_dir,
        spec,
        &mut files,
        &mut entry_count,
        &mut total_size,
    )?;
    let Some(manifest_bytes) = files.get("typst.toml") else {
        return Err(package_error(
            spec,
            "キャッシュに typst.toml が見つかりません",
        ));
    };
    validate_manifest_and_entrypoint(manifest_bytes.as_slice(), spec, |entrypoint| {
        files.contains_key(entrypoint)
    })?;
    Ok(PackageFiles::from_files(files))
}

fn collect_cached_files(
    root: &Path,
    current: &Path,
    spec: &PackageSpec,
    files: &mut HashMap<String, Bytes>,
    entry_count: &mut usize,
    total_size: &mut u64,
) -> Result<(), TepstError> {
    let entries = fs::read_dir(current)
        .map_err(|error| package_error(spec, format!("キャッシュを読めません: {error}")))?;
    for entry in entries {
        *entry_count += 1;
        if *entry_count > MAX_ENTRIES {
            return Err(package_error(
                spec,
                format!("キャッシュ内のエントリ数が上限（{MAX_ENTRIES}）を超えています"),
            ));
        }
        let entry = entry
            .map_err(|error| package_error(spec, format!("キャッシュを読めません: {error}")))?;
        let path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|error| package_error(spec, format!("キャッシュを読めません: {error}")))?;
        if file_type.is_symlink() {
            return Err(package_error(
                spec,
                "キャッシュ内のシンボリックリンクは読み込めません",
            ));
        }
        if file_type.is_dir() {
            collect_cached_files(root, &path, spec, files, entry_count, total_size)?;
        } else if file_type.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|error| package_error(spec, error.to_string()))?;
            let key = relative_key(relative, spec)?;
            let data = read_limited_file_with(
                &path,
                MAX_ENTRY_BYTES,
                MAX_TOTAL_BYTES,
                spec,
                &key,
                total_size,
            )?;
            files.insert(key, Bytes::new(data));
        } else {
            return Err(package_error(
                spec,
                "キャッシュ内に通常のファイルでないエントリがあります",
            ));
        }
    }
    Ok(())
}

fn relative_key(relative: &Path, spec: &PackageSpec) -> Result<String, TepstError> {
    let mut parts = Vec::new();
    for component in relative.components() {
        let std::path::Component::Normal(part) = component else {
            return Err(package_error(spec, "キャッシュ内のパスが不正です"));
        };
        let part = part.to_str().ok_or_else(|| {
            package_error(spec, "キャッシュ内のファイル名が UTF-8 ではありません")
        })?;
        parts.push(part);
    }
    Ok(parts.join("/"))
}

fn read_limited_file_with(
    path: &Path,
    max_entry_bytes: u64,
    max_total_bytes: u64,
    spec: &PackageSpec,
    name: &str,
    total_size: &mut u64,
) -> Result<Vec<u8>, TepstError> {
    let file = File::open(path).map_err(|error| match error.kind() {
        ErrorKind::NotFound => package_error(spec, format!("キャッシュが見つかりません: {name}")),
        _ => package_error(spec, format!("{name} を読めません: {error}")),
    })?;
    let mut reader = file.take(max_entry_bytes + 1);
    let mut data = Vec::new();
    reader
        .read_to_end(&mut data)
        .map_err(|error| package_error(spec, format!("{name} を読めません: {error}")))?;
    let len = data.len() as u64;
    if len > max_entry_bytes {
        return Err(package_error(
            spec,
            format!("キャッシュファイルが大きすぎます: {name}"),
        ));
    }
    *total_size += len;
    if *total_size > max_total_bytes {
        return Err(package_error(
            spec,
            format!("キャッシュの合計サイズが上限（{max_total_bytes} バイト）を超えています"),
        ));
    }
    Ok(data)
}

fn temporary_dir(parent: &Path, spec: &PackageSpec) -> PathBuf {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_nanos());
    let mut random = [0_u8; 8];
    let random_hex = if getrandom::fill(&mut random).is_ok() {
        u64::from_ne_bytes(random)
    } else {
        0
    };
    parent.join(format!(
        ".tmp-{}-{}-{nonce}-{random_hex:016x}",
        spec.version,
        std::process::id()
    ))
}

fn package_error(spec: &PackageSpec, message: impl Into<String>) -> TepstError {
    TepstError::Package {
        spec: spec.to_string(),
        message: message.into(),
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::thread;

    use flate2::Compression;
    use flate2::write::GzEncoder;
    use tar::{Builder, Header};
    use tepst_model::{BlockNode, CheckOptions, Document, DocumentMeta, PdfOptions, RawTypstBlock};
    use tepst_render::{MemoryAssetProvider, Session};

    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let mut random = [0_u8; 4];
        let _ = getrandom::fill(&mut random);
        let path = std::env::temp_dir().join(format!(
            "tepst-native-pkg-{name}-{}-{:08x}",
            std::process::id(),
            u32::from_ne_bytes(random)
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn build_tar_gz(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        {
            let mut builder = Builder::new(&mut encoder);
            for (path, data) in entries {
                let mut header = Header::new_gnu();
                header.set_size(data.len() as u64);
                header.set_mode(0o644);
                header.set_cksum();
                builder
                    .append_data(&mut header, *path, std::io::Cursor::new(data))
                    .unwrap();
            }
            builder.finish().unwrap();
        }
        encoder.finish().unwrap()
    }

    /// モック HTTP サーバーを起動し、`(ベースURL, リクエスト数, 停止ハンドル)` を返す。
    struct MockServer {
        base_url: String,
        requests: Arc<AtomicUsize>,
        shutdown: Arc<AtomicBool>,
        handle: Option<thread::JoinHandle<()>>,
    }

    impl MockServer {
        fn start(routes: Vec<(&'static str, Vec<u8>)>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            listener.set_nonblocking(true).unwrap();

            let requests = Arc::new(AtomicUsize::new(0));
            let shutdown = Arc::new(AtomicBool::new(false));
            let routes: HashMap<String, Vec<u8>> = routes
                .into_iter()
                .map(|(path, body)| (path.to_owned(), body))
                .collect();

            let req_count = Arc::clone(&requests);
            let stop = Arc::clone(&shutdown);
            let handle = thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            let _ = stream.set_nonblocking(false);
                            req_count.fetch_add(1, Ordering::SeqCst);
                            let mut reader = BufReader::new(&stream);
                            let mut request_line = String::new();
                            if reader.read_line(&mut request_line).is_ok() {
                                // ヘッダを読み飛ばす
                                let mut line = String::new();
                                loop {
                                    line.clear();
                                    if reader.read_line(&mut line).is_err()
                                        || line.trim().is_empty()
                                    {
                                        break;
                                    }
                                }
                                let path = request_line.split_whitespace().nth(1).unwrap_or("/");
                                if let Some(body) = routes.get(path) {
                                    let header = format!(
                                        "HTTP/1.1 200 OK\r\nContent-Type: application/gzip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                        body.len()
                                    );
                                    let _ = stream.write_all(header.as_bytes());
                                    let _ = stream.write_all(body);
                                } else {
                                    let _ = stream.write_all(
                                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                                    );
                                }
                                let _ = stream.flush();
                            }
                        }
                        Err(error) if error.kind() == ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(_) => break,
                    }
                }
            });

            Self {
                base_url: format!("http://{addr}/preview"),
                requests,
                shutdown,
                handle: Some(handle),
            }
        }
    }

    impl Drop for MockServer {
        fn drop(&mut self) {
            self.shutdown.store(true, Ordering::SeqCst);
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    #[test]
    fn downloads_caches_and_resolves_transitive_packages() {
        let child_archive = build_tar_gz(&[
            (
                "typst.toml",
                br#"[package]
name = "child"
version = "0.2.0"
entrypoint = "lib.typ"
"#,
            ),
            ("lib.typ", br#"#let greet = "Hi""#),
        ]);
        let parent_archive = build_tar_gz(&[
            (
                "./typst.toml",
                br#"[package]
name = "parent"
version = "0.1.0"
entrypoint = "src/lib.typ"
"#,
            ),
            (
                "./src/lib.typ",
                br#"#import "@preview/child:0.2.0": greet
#let render() = [#greet from parent]
"#,
            ),
        ]);

        let server = MockServer::start(vec![
            ("/preview/child-0.2.0.tar.gz", child_archive),
            ("/preview/parent-0.1.0.tar.gz", parent_archive),
        ]);

        let cache_dir = temp_dir("transitive");
        let cache = Arc::new(PackageCache::with_base_url(
            cache_dir.clone(),
            server.base_url.clone(),
        ));
        let fonts_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/fonts");
        let fonts = Arc::new(crate::load_fonts(&fonts_dir).unwrap());

        let doc = Document::new(
            DocumentMeta::new("2026-11-27T00:00:00Z", "tepst/1.0.0"),
            vec![BlockNode::RawTypst(RawTypstBlock {
                id: "r1".into(),
                src: r#"#import "@preview/parent:0.1.0": render
#render()"#
                    .into(),
            })],
        );

        let mut session = Session::new(fonts.clone(), Arc::new(MemoryAssetProvider::new()), cache);
        let pdf = session.export_pdf(&doc, &PdfOptions::default()).unwrap();
        assert!(pdf.starts_with(b"%PDF-"));
        assert_eq!(server.requests.load(Ordering::SeqCst), 2);
        assert!(cache_dir.join("preview/parent/0.1.0/typst.toml").is_file());
        assert!(cache_dir.join("preview/child/0.2.0/typst.toml").is_file());

        // サーバー停止後（オフライン）でもキャッシュから組版できること
        drop(server);
        let offline_cache = Arc::new(PackageCache::with_base_url(
            cache_dir.clone(),
            "http://127.0.0.1:1/preview",
        ));
        let mut offline_session =
            Session::new(fonts, Arc::new(MemoryAssetProvider::new()), offline_cache);
        let check = offline_session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap();
        assert_eq!(check.diagnostics, Vec::new());
        assert_eq!(check.page_count, Some(1));

        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn offline_without_cache_returns_package_error_and_diagnostic() {
        // 到達しないポートへ接続を試みさせる（接続拒否で即失敗）
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let cache_dir = temp_dir("offline");
        let cache = Arc::new(PackageCache::with_base_url(
            cache_dir.clone(),
            format!("http://127.0.0.1:{port}/preview"),
        ));
        let spec: PackageSpec = "@preview/missing:1.0.0".parse().unwrap();
        let err = cache.resolve(&spec).unwrap_err();
        assert!(
            matches!(err, TepstError::Package { ref spec, .. } if spec == "@preview/missing:1.0.0"),
            "{err:?}"
        );

        let fonts_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/fonts");
        let fonts = Arc::new(crate::load_fonts(&fonts_dir).unwrap());
        let doc = Document::new(
            DocumentMeta::new("2026-11-27T00:00:00Z", "tepst/1.0.0"),
            vec![BlockNode::RawTypst(RawTypstBlock {
                id: "r1".into(),
                src: r#"#import "@preview/missing:1.0.0": *"#.into(),
            })],
        );
        let mut session = Session::new(fonts, Arc::new(MemoryAssetProvider::new()), cache);
        let check = session
            .check(&doc, &CheckOptions { generation: 1 })
            .unwrap();
        assert_eq!(check.page_count, None);
        assert!(
            check
                .diagnostics
                .iter()
                .any(|d| d.block_id.as_deref() == Some("r1") && d.range.is_some()),
            "{:?}",
            check.diagnostics
        );

        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn rejects_non_preview_namespace_and_404() {
        let server = MockServer::start(vec![]);
        let cache_dir = temp_dir("404");
        let cache = PackageCache::with_base_url(cache_dir.clone(), server.base_url.clone());

        let local_spec: PackageSpec = "@local/my-pkg:0.1.0".parse().unwrap();
        assert!(matches!(
            cache.resolve(&local_spec),
            Err(TepstError::Package { .. })
        ));
        // @preview 以外は HTTP リクエストを飛ばさない
        assert_eq!(server.requests.load(Ordering::SeqCst), 0);

        let not_found_spec: PackageSpec = "@preview/nope:0.1.0".parse().unwrap();
        let err = cache.resolve(&not_found_spec).unwrap_err();
        assert!(
            matches!(err, TepstError::Package { ref message, .. } if message.contains("404")),
            "{err:?}"
        );
        assert!(!cache_dir.join("preview/nope/0.1.0").exists());

        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn rejects_malformed_and_unsafe_archives_without_leaving_cache() {
        // 1. 壊れた gzip
        let bad_gzip = b"not gzip".to_vec();
        // 2. typst.toml が無いアーカイブ
        let missing_manifest = build_tar_gz(&[("lib.typ", b"")]);
        // 3. パストラバーサル（tar ヘッダを直接構築して `../evil.typ` を埋め込む）
        let traversal_tar = {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
            {
                let mut tar_bytes = Vec::new();
                let mut header = Header::new_gnu();
                let path_bytes = b"../evil.typ";
                header.as_gnu_mut().unwrap().name[..path_bytes.len()].copy_from_slice(path_bytes);
                header.set_size(4);
                header.set_mode(0o644);
                header.set_entry_type(EntryType::Regular);
                header.set_cksum();
                tar_bytes.extend_from_slice(header.as_bytes());
                tar_bytes.extend_from_slice(b"evil");
                tar_bytes.resize(tar_bytes.len() + 508, 0);
                tar_bytes.resize(tar_bytes.len() + 1024, 0);
                encoder.write_all(&tar_bytes).unwrap();
            }
            encoder.finish().unwrap()
        };
        // 4. シンボリックリンク入りアーカイブ
        let symlink_tar = {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
            {
                let mut builder = Builder::new(&mut encoder);
                let mut header = Header::new_gnu();
                header.set_entry_type(EntryType::Symlink);
                header.set_size(0);
                header.set_mode(0o777);
                builder
                    .append_link(&mut header, "link.typ", "/etc/passwd")
                    .unwrap();
                builder.finish().unwrap();
            }
            encoder.finish().unwrap()
        };

        let server = MockServer::start(vec![
            ("/preview/badgz-0.1.0.tar.gz", bad_gzip),
            ("/preview/nomanifest-0.1.0.tar.gz", missing_manifest),
            ("/preview/traversal-0.1.0.tar.gz", traversal_tar),
            ("/preview/symlink-0.1.0.tar.gz", symlink_tar),
        ]);

        let cache_dir = temp_dir("unsafe");
        let cache = PackageCache::with_base_url(cache_dir.clone(), server.base_url.clone());

        for name in ["badgz", "nomanifest", "traversal", "symlink"] {
            let spec: PackageSpec = format!("@preview/{name}:0.1.0").parse().unwrap();
            let err = cache.resolve(&spec).unwrap_err();
            assert!(matches!(err, TepstError::Package { .. }), "{name}: {err:?}");
            assert!(
                !cache_dir.join("preview").join(name).join("0.1.0").exists(),
                "{name} のキャッシュが残っている"
            );
        }

        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn rejects_slash_in_package_name_without_network() {
        let server = MockServer::start(vec![]);
        let cache_dir = temp_dir("slash");
        let cache = PackageCache::with_base_url(cache_dir.clone(), server.base_url.clone());
        let mut spec: PackageSpec = "@preview/demo:0.1.0".parse().unwrap();
        spec.name = "a/../../b".into();
        let err = cache.resolve(&spec).unwrap_err();
        assert!(matches!(err, TepstError::Package { .. }), "{err:?}");
        assert_eq!(server.requests.load(Ordering::SeqCst), 0);
        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn https_only_rejects_http_url_before_connecting() {
        let server = MockServer::start(vec![]);
        let cache_dir = temp_dir("https-only");
        let default_cache = PackageCache::new(cache_dir.clone());
        assert!(default_cache.https_only);

        let cache = PackageCache::with_base_url(cache_dir.clone(), server.base_url.clone())
            .with_https_only(true);
        let spec: PackageSpec = "@preview/demo:0.1.0".parse().unwrap();
        let err = cache.resolve(&spec).unwrap_err();
        assert!(matches!(err, TepstError::Package { .. }), "{err:?}");
        assert_eq!(server.requests.load(Ordering::SeqCst), 0);
        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn rejects_truncated_and_corrupt_crc_gzip_streams() {
        let valid = build_tar_gz(&[
            (
                "typst.toml",
                br#"[package]
name = "gzbad"
version = "0.1.0"
entrypoint = "lib.typ"
"#,
            ),
            ("lib.typ", b"#let x = 1\n"),
        ]);
        // gzip 末尾 8 バイト（CRC32 + ISIZE）を削る
        let truncated = valid[..valid.len() - 4].to_vec();
        // CRC32 の 1 バイトを反転させる
        let mut bad_crc = valid;
        let crc_idx = bad_crc.len() - 8;
        bad_crc[crc_idx] ^= 0xff;

        let server = MockServer::start(vec![
            ("/preview/trunc-0.1.0.tar.gz", truncated),
            ("/preview/badcrc-0.1.0.tar.gz", bad_crc),
        ]);
        let cache_dir = temp_dir("gzip-eof");
        let cache = PackageCache::with_base_url(cache_dir.clone(), server.base_url.clone());

        for (name, body) in [
            ("trunc", "typst.toml の版に合わせて個別に確認する"),
            ("badcrc", "crc"),
        ] {
            let _ = body;
            let spec: PackageSpec = format!("@preview/{name}:0.1.0").parse().unwrap();
            let err = cache.resolve(&spec).unwrap_err();
            assert!(matches!(err, TepstError::Package { .. }), "{name}: {err:?}");
            assert!(
                !cache_dir.join("preview").join(name).join("0.1.0").exists(),
                "{name} の壊れたキャッシュが残っている"
            );
        }

        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn invalidates_corrupted_cache_and_redownloads() {
        let valid_archive = build_tar_gz(&[
            (
                "typst.toml",
                br#"[package]
name = "repair"
version = "0.1.0"
entrypoint = "lib.typ"
"#,
            ),
            ("lib.typ", b"#let ok = \"recovered\"\n"),
        ]);
        let server = MockServer::start(vec![("/preview/repair-0.1.0.tar.gz", valid_archive)]);
        let cache_dir = temp_dir("repair");
        let pkg_dir = cache_dir.join("preview/repair/0.1.0");
        fs::create_dir_all(&pkg_dir).unwrap();
        // typst.toml はあるが entrypoint の lib.typ が欠けている破損キャッシュ
        fs::write(
            pkg_dir.join("typst.toml"),
            b"[package]\nname = \"repair\"\nversion = \"0.1.0\"\nentrypoint = \"lib.typ\"\n",
        )
        .unwrap();

        let cache = PackageCache::with_base_url(cache_dir.clone(), server.base_url.clone());
        let spec: PackageSpec = "@preview/repair:0.1.0".parse().unwrap();
        let files = cache.resolve(&spec).unwrap();
        assert_eq!(server.requests.load(Ordering::SeqCst), 1);
        assert!(files.get("lib.typ").is_some());

        // 次は破損した typst.toml を置いて再取得させる
        fs::write(pkg_dir.join("typst.toml"), b"not valid toml = =").unwrap();
        let files_again = cache.resolve(&spec).unwrap();
        assert_eq!(server.requests.load(Ordering::SeqCst), 2);
        assert!(files_again.get("lib.typ").is_some());

        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn enforces_decompressed_and_entry_limits() {
        let spec: PackageSpec = "@preview/limits:0.1.0".parse().unwrap();

        // 1. 展開ストリーム合計サイズが上限を超える（通常ファイル + パディングの合計）
        let stream_over = build_tar_gz(&[
            (
                "typst.toml",
                b"[package]\nname = \"limits\"\nversion = \"0.1.0\"\nentrypoint = \"lib.typ\"\n",
            ),
            ("lib.typ", &[b'a'; 2048]),
        ]);
        let dest = temp_dir("stream-over");
        let err = extract_archive_with_limits(
            &stream_over,
            &dest,
            &spec,
            ExtractLimits {
                decompressed_bytes: 2560,
                entry_bytes: 4096,
                entries: 16,
            },
        )
        .unwrap_err();
        assert!(matches!(err, TepstError::Package { .. }), "{err:?}");
        let _ = fs::remove_dir_all(&dest);

        // 2. ディレクトリのみのエントリが entries 上限を超える
        let many_dirs = {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
            {
                let mut builder = Builder::new(&mut encoder);
                for idx in 0..5 {
                    let mut header = Header::new_gnu();
                    header.set_entry_type(EntryType::Directory);
                    header.set_size(0);
                    header.set_mode(0o755);
                    builder
                        .append_data(&mut header, format!("d{idx}/"), std::io::empty())
                        .unwrap();
                }
                builder.finish().unwrap();
            }
            encoder.finish().unwrap()
        };
        let dest = temp_dir("many-dirs");
        let err = extract_archive_with_limits(
            &many_dirs,
            &dest,
            &spec,
            ExtractLimits {
                decompressed_bytes: 1024 * 1024,
                entry_bytes: 4096,
                entries: 4,
            },
        )
        .unwrap_err();
        assert!(matches!(err, TepstError::Package { .. }), "{err:?}");
        let _ = fs::remove_dir_all(&dest);

        // 3. 単一ファイルサイズが entry_bytes 上限を超える
        let entry_over = build_tar_gz(&[
            (
                "typst.toml",
                b"[package]\nname = \"limits\"\nversion = \"0.1.0\"\nentrypoint = \"lib.typ\"\n",
            ),
            ("lib.typ", &[b'b'; 512]),
        ]);
        let dest = temp_dir("entry-over");
        let err = extract_archive_with_limits(
            &entry_over,
            &dest,
            &spec,
            ExtractLimits {
                decompressed_bytes: 1024 * 1024,
                entry_bytes: 256,
                entries: 16,
            },
        )
        .unwrap_err();
        assert!(matches!(err, TepstError::Package { .. }), "{err:?}");
        let _ = fs::remove_dir_all(&dest);
    }

    #[test]
    fn rejects_empty_clean_name_hardlink_and_case_duplicates() {
        let spec: PackageSpec = "@preview/limits:0.1.0".parse().unwrap();

        // 1. "///" のような空 clean_name エントリを拒否する
        let slash_only = {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
            {
                let mut tar_bytes = Vec::new();
                let mut header = Header::new_gnu();
                let path_bytes = b"///";
                header.as_gnu_mut().unwrap().name[..path_bytes.len()].copy_from_slice(path_bytes);
                header.set_size(0);
                header.set_mode(0o644);
                header.set_entry_type(EntryType::Regular);
                header.set_cksum();
                tar_bytes.extend_from_slice(header.as_bytes());
                tar_bytes.resize(tar_bytes.len() + 1024, 0);
                encoder.write_all(&tar_bytes).unwrap();
            }
            encoder.finish().unwrap()
        };
        let dest = temp_dir("slash-only");
        let err = extract_archive_with_limits(&slash_only, &dest, &spec, DEFAULT_EXTRACT_LIMITS)
            .unwrap_err();
        assert!(matches!(err, TepstError::Package { .. }), "{err:?}");
        let _ = fs::remove_dir_all(&dest);

        // 2. ハードリンク (EntryType::Link) を拒否する
        let hardlink_tar = {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
            {
                let mut builder = Builder::new(&mut encoder);
                let mut header = Header::new_gnu();
                header.set_entry_type(EntryType::Link);
                header.set_size(0);
                header.set_mode(0o644);
                builder
                    .append_link(&mut header, "hard.typ", "typst.toml")
                    .unwrap();
                builder.finish().unwrap();
            }
            encoder.finish().unwrap()
        };
        let dest = temp_dir("hardlink");
        let err = extract_archive_with_limits(&hardlink_tar, &dest, &spec, DEFAULT_EXTRACT_LIMITS)
            .unwrap_err();
        assert!(matches!(err, TepstError::Package { .. }), "{err:?}");
        let _ = fs::remove_dir_all(&dest);

        // 3. 大文字小文字違いの重複エントリを拒否する
        let dup_tar = build_tar_gz(&[
            (
                "typst.toml",
                b"[package]\nname = \"limits\"\nversion = \"0.1.0\"\nentrypoint = \"lib.typ\"\n",
            ),
            ("Lib.typ", b""),
            ("lib.typ", b""),
        ]);
        let dest = temp_dir("case-dup");
        let err = extract_archive_with_limits(&dup_tar, &dest, &spec, DEFAULT_EXTRACT_LIMITS)
            .unwrap_err();
        assert!(matches!(err, TepstError::Package { .. }), "{err:?}");
        let _ = fs::remove_dir_all(&dest);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_inside_existing_cache_dir() {
        let cache_dir = temp_dir("cached-symlink");
        let pkg_dir = cache_dir.join("preview/sym/0.1.0");
        fs::create_dir_all(&pkg_dir).unwrap();
        fs::write(
            pkg_dir.join("typst.toml"),
            b"[package]\nname = \"sym\"\nversion = \"0.1.0\"\nentrypoint = \"lib.typ\"\n",
        )
        .unwrap();
        std::os::unix::fs::symlink("/etc/passwd", pkg_dir.join("lib.typ")).unwrap();

        let spec: PackageSpec = "@preview/sym:0.1.0".parse().unwrap();
        let err = read_cached_dir(&pkg_dir, &spec).unwrap_err();
        assert!(matches!(err, TepstError::Package { .. }), "{err:?}");
        let _ = fs::remove_dir_all(&cache_dir);
    }
}
