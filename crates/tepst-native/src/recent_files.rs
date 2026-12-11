// 初版: Antigravity / Gemini 4 Neon / 2026-11-19 (#134)

//! 最近使ったファイルの永続化（`docs/04_frontend.md` §2、`docs/02_architecture.md` §7.2）。
//!
//! 保存先のディレクトリは呼び出し側（Tauri の path API・Electron の `userData` など）から受け取る。
//! JS へ返す [`RecentFile`] には不透明な `id` と表示名・日時だけを含め、生のパスは渡さない。

use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tepst_model::TepstError;

use crate::io_error;
use crate::settings::write_json_atomic;
use crate::timestamp::now_rfc3339;

const RECENT_FILES_NAME: &str = "recent-files.json";
const MAX_RECENT_FILES: usize = 10;
const ID_BYTES: usize = 16;

/// TS の `RecentFile`（04 §2）。`id` は不透明な識別子で、パスを含まない。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    /// 不透明な識別子。`openRecentFile` に渡す。
    pub id: String,
    /// 表示するファイル名。
    pub name: String,
    /// 最後に開いた・保存した時刻（RFC 3339 の UTC）。
    pub opened_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct StoredRecentFile {
    id: String,
    name: String,
    path: PathBuf,
    opened_at: String,
}

impl From<&StoredRecentFile> for RecentFile {
    fn from(entry: &StoredRecentFile) -> Self {
        Self {
            id: entry.id.clone(),
            name: entry.name.clone(),
            opened_at: entry.opened_at.clone(),
        }
    }
}

/// 最近使ったファイルを保存・読み込みするストア。
///
/// 保存先のディレクトリは呼び出し側が渡す（02 §7.2 の 1）。
#[derive(Debug)]
pub struct RecentFilesStore {
    path: PathBuf,
    lock: Mutex<()>,
}

impl RecentFilesStore {
    /// `dir` の直下の `recent-files.json` を使うストアを作る。
    #[must_use]
    pub fn new(dir: &Path) -> Self {
        Self {
            path: dir.join(RECENT_FILES_NAME),
            lock: Mutex::new(()),
        }
    }

    /// 最近使ったファイルの一覧（新しい順）を返す。ファイルが無い・JSON が壊れているときは空の配列を返す。
    ///
    /// # Errors
    ///
    /// ファイルの読み込みに失敗したときは [`TepstError::Io`] を返す。
    pub fn list(&self) -> Result<Vec<RecentFile>, TepstError> {
        let _guard = self.lock.lock().map_err(|_| lock_error())?;
        let entries = read_entries(&self.path)?;
        Ok(entries.iter().map(RecentFile::from).collect())
    }

    /// 開いた・保存したファイルのパスを先頭へ記録し、更新後の一覧を返す。
    ///
    /// 同じパスが既にあれば先頭へ移して日時を更新し、最大 [`MAX_RECENT_FILES`] 件に保つ。
    ///
    /// # Errors
    ///
    /// 乱数の取得に失敗したときは [`TepstError::Internal`]、
    /// ファイルの読み書きに失敗したときは [`TepstError::Io`] を返す。
    pub fn record(&self, file_path: &Path) -> Result<Vec<RecentFile>, TepstError> {
        let _guard = self.lock.lock().map_err(|_| lock_error())?;
        let mut entries = read_entries(&self.path)?;
        let existing_id = entries
            .iter()
            .position(|entry| entry.path == file_path)
            .map(|index| entries.remove(index).id);
        let id = match existing_id {
            Some(id) => id,
            None => random_hex()?,
        };
        let name = file_path
            .file_name()
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_default();
        entries.insert(
            0,
            StoredRecentFile {
                id,
                name,
                path: file_path.to_path_buf(),
                opened_at: now_rfc3339(),
            },
        );
        entries.truncate(MAX_RECENT_FILES);
        write_json_atomic(&self.path, &entries)?;
        Ok(entries.iter().map(RecentFile::from).collect())
    }

    /// 不透明な `id` に対応するパスを返す。覚えのない `id` は拒否する。
    ///
    /// # Errors
    ///
    /// 覚えのない `id` のときは [`TepstError::Internal`]、
    /// ファイルの読み込みに失敗したときは [`TepstError::Io`] を返す。
    pub fn resolve_path(&self, id: &str) -> Result<PathBuf, TepstError> {
        let _guard = self.lock.lock().map_err(|_| lock_error())?;
        let entries = read_entries(&self.path)?;
        entries
            .into_iter()
            .find(|entry| entry.id == id)
            .map(|entry| entry.path)
            .ok_or_else(|| TepstError::Internal {
                message: "覚えのない最近使ったファイルです".to_owned(),
            })
    }
}

fn read_entries(path: &Path) -> Result<Vec<StoredRecentFile>, TepstError> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(io_error(path, error)),
    };
    // 破損した JSON は空の一覧へフォールバックし、次の record で正常な JSON に回復できるようにする
    Ok(serde_json::from_str(&text).unwrap_or_default())
}

fn random_hex() -> Result<String, TepstError> {
    let mut bytes = [0_u8; ID_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| TepstError::Internal {
        message: format!("識別子の乱数を取得できません: {error}"),
    })?;
    let mut hex = String::with_capacity(ID_BYTES * 2);
    for byte in bytes {
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

fn lock_error() -> TepstError {
    TepstError::Internal {
        message: "最近使ったファイルストアのロックに失敗しました".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("tepst-recent-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn returns_empty_when_file_is_missing() {
        let dir = temp_dir("empty");
        let store = RecentFilesStore::new(&dir);
        assert_eq!(store.list().unwrap(), Vec::new());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn persists_deduplicates_and_caps_entries() {
        let dir = temp_dir("persist");
        let store = RecentFilesStore::new(&dir);
        for index in 0..12 {
            store
                .record(&dir.join(format!("doc-{index}.tepst")))
                .unwrap();
        }
        let list = store.list().unwrap();
        assert_eq!(list.len(), MAX_RECENT_FILES);
        assert_eq!(list[0].name, "doc-11.tepst");
        assert_eq!(list[9].name, "doc-2.tepst");

        // 既にあるパスを再び記録すると、同じ id のまま先頭へ移る
        let target_id = list[5].id.clone();
        let target_path = store.resolve_path(&target_id).unwrap();
        let updated = store.record(&target_path).unwrap();
        assert_eq!(updated.len(), MAX_RECENT_FILES);
        assert_eq!(updated[0].id, target_id);
        assert_eq!(updated[0].name, "doc-6.tepst");

        // 別のインスタンス（再起動を模擬）から同じ一覧が読め、パスは公開されない
        let reopened = RecentFilesStore::new(&dir);
        let listed = reopened.list().unwrap();
        assert_eq!(listed[0].id, target_id);
        assert_eq!(reopened.resolve_path(&target_id).unwrap(), target_path);
        let serialized = serde_json::to_string(&listed[0]).unwrap();
        assert!(!serialized.contains("path"));

        // 覚えのない id は拒否する
        let error = reopened.resolve_path("unknown-id").unwrap_err();
        assert!(matches!(error, TepstError::Internal { .. }));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn recovers_from_corrupted_json_on_list_and_record() {
        let dir = temp_dir("corrupted");
        fs::write(dir.join(RECENT_FILES_NAME), "not-json").unwrap();
        let store = RecentFilesStore::new(&dir);
        assert_eq!(store.list().unwrap(), Vec::new());

        let recorded = store.record(&dir.join("recovered.tepst")).unwrap();
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].name, "recovered.tepst");
        assert_eq!(RecentFilesStore::new(&dir).list().unwrap(), recorded);
        fs::remove_dir_all(dir).unwrap();
    }
}
