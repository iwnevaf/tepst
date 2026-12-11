// 初版: Claude Code / Opus 5.5 / 2026-11-18 (#130)

//! 作業ディレクトリの `assets/` から読む `AssetProvider`（デスクトップ版。02 §3、03 §3）。

use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use tepst_model::TepstError;
use tepst_render::{AssetProvider, Bytes, is_asset_path};

/// 作業ディレクトリの `assets/` のファイルを供給する `AssetProvider`。
///
/// `assets/<ファイル名>` の形（[`is_asset_path`]）のパスだけを、`asset_dir` の直下の通常のファイルとして読む。
/// シンボリックリンクなど通常のファイルでないものは、作業ディレクトリの外を読まないように「見つからない」にする。
/// 読むたびにファイルを開くので、開いた後に作業ディレクトリが変わっても、次のコンパイルで新しい中身を読む。
#[derive(Debug, Clone)]
pub struct WorkDirAssets {
    asset_dir: PathBuf,
}

impl WorkDirAssets {
    /// `asset_dir`（作業ディレクトリの `assets/`）から読む。`asset_dir` が無ければ、どのアセットも見つからない。
    #[must_use]
    pub fn new(asset_dir: PathBuf) -> Self {
        Self { asset_dir }
    }
}

impl WorkDirAssets {
    /// [`AssetProvider::read`] と同じ検査で読み、バイト列をそのまま返す（エディタの表示用。#490）。
    ///
    /// # Errors
    ///
    /// [`AssetProvider::read`] と同じ。
    pub fn read_bytes(&self, path: &str) -> Result<Vec<u8>, TepstError> {
        let not_found = || TepstError::AssetNotFound {
            path: path.to_owned(),
        };
        let Some(name) = path.strip_prefix("assets/").filter(|_| is_asset_path(path)) else {
            return Err(not_found());
        };
        let file = self.asset_dir.join(name);
        let io_error = |error| TepstError::Io {
            // 作業ディレクトリのパスは renderer に届けない（03 §5）
            message: format!("画像 {path} を読めません: {error}"),
        };
        // 先に symlink_metadata でシンボリックリンク（Windows のリパースポイント）を弾く。
        // ここで確かめてから File::open するまでの間の入れ替え（TOCTOU）は、依存を増やさないため
        // O_NOFOLLOW 等を使わず許容する（作業ディレクトリはアプリの一時ディレクトリで、展開時に
        // シンボリックリンクを拒否している）。
        match fs::symlink_metadata(&file) {
            Ok(metadata) if metadata.is_file() => {}
            Ok(_) => return Err(not_found()),
            Err(error) if error.kind() == ErrorKind::NotFound => return Err(not_found()),
            Err(error) => return Err(io_error(error)),
        }
        let open_path = match self.resolve_exact_path(&file, name, |path| fs::canonicalize(path)) {
            Ok(Some(path)) => path,
            Ok(None) => return Err(not_found()),
            Err(error) if error.kind() == ErrorKind::NotFound => return Err(not_found()),
            Err(error) => return Err(io_error(error)),
        };
        let mut handle = match File::open(&open_path) {
            Ok(handle) => handle,
            Err(error) if error.kind() == ErrorKind::NotFound => return Err(not_found()),
            Err(error) => return Err(io_error(error)),
        };
        // 開いたハンドルが通常のファイルであることを確かめてから読む（ディレクトリやデバイスへの入れ替えを防ぐ）
        match handle.metadata() {
            Ok(metadata) if metadata.is_file() => {}
            Ok(_) => return Err(not_found()),
            Err(error) => return Err(io_error(error)),
        }
        let mut data = Vec::new();
        match handle.read_to_end(&mut data) {
            Ok(_) => Ok(data),
            Err(error) if error.kind() == ErrorKind::NotFound => Err(not_found()),
            Err(error) => Err(io_error(error)),
        }
    }
}

impl WorkDirAssets {
    /// `file` の実ファイル名が `name` と完全に（大文字・小文字も）一致するかを確かめ、開くパスを返す。
    ///
    /// 通常は `fs::canonicalize` の末尾成分で O(1) に検査する（Windows では `GetFinalPathNameByHandleW` 相当で
    /// 実際の名前が得られ、8.3 形式の短い名前も弾ける。Linux の `realpath` は大文字・小文字を直さないため、作業
    /// ディレクトリが大文字・小文字を区別するファイルシステムにある前提である。macOS での挙動は実機未確認）。
    /// RAM ディスクなど `canonicalize` が `NotFound` 以外で失敗する環境では、速さより読めることを優先し
    /// `read_dir` による一致検査（[`Self::has_exact_name`]）へフォールバックする（03 §3・§6.6。#532）。
    fn resolve_exact_path(
        &self,
        file: &Path,
        name: &str,
        canonicalize: impl FnOnce(&Path) -> std::io::Result<PathBuf>,
    ) -> std::io::Result<Option<PathBuf>> {
        match canonicalize(file) {
            Ok(canonical) => {
                if canonical.file_name() == Some(OsStr::new(name)) {
                    Ok(Some(canonical))
                } else {
                    Ok(None)
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(_) => {
                if self.has_exact_name(name)? {
                    Ok(Some(file.to_path_buf()))
                } else {
                    Ok(None)
                }
            }
        }
    }

    /// `asset_dir` の直下に、名前が `name` と完全に（大文字・小文字も）一致する項目があるか。
    fn has_exact_name(&self, name: &str) -> std::io::Result<bool> {
        for entry in fs::read_dir(&self.asset_dir)? {
            if entry?.file_name() == name {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

impl AssetProvider for WorkDirAssets {
    fn read(&self, path: &str) -> Result<Bytes, TepstError> {
        self.read_bytes(path).map(Bytes::new)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("tepst-native-assets-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn reads_files_directly_under_the_asset_dir() {
        let dir = temp_dir("read");
        let asset_dir = dir.join("assets");
        fs::create_dir_all(asset_dir.join("sub")).unwrap();
        fs::write(asset_dir.join("a.png"), b"png").unwrap();
        fs::write(asset_dir.join("sub/b.png"), b"nested").unwrap();
        fs::write(dir.join("outside.png"), b"outside").unwrap();
        let assets = WorkDirAssets::new(asset_dir.clone());

        assert_eq!(assets.read("assets/a.png").unwrap().as_slice(), b"png");
        // 作業ディレクトリの中の変更は、次の読み込みで拾う
        fs::write(asset_dir.join("a.png"), b"changed").unwrap();
        assert_eq!(assets.read("assets/a.png").unwrap().as_slice(), b"changed");

        for path in [
            "assets/missing.png",
            "assets/sub/b.png",
            "assets/../outside.png",
            "assets/..",
            "assets/sub",
            "outside.png",
            "assets/C:outside.png",
            "assets/NUL",
            "assets/CON.png",
            "assets/a.png.",
            "assets/a.png ",
        ] {
            assert_eq!(
                assets.read(path),
                Err(TepstError::AssetNotFound {
                    path: path.to_owned()
                }),
                "{path}"
            );
        }

        // assets/ が無い作業ディレクトリでは、どれも見つからない
        let empty = WorkDirAssets::new(dir.join("none"));
        assert!(matches!(
            empty.read("assets/a.png"),
            Err(TepstError::AssetNotFound { .. })
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_only_the_exact_file_name() {
        // 03 §3（#502）: 大文字・小文字を区別しないファイルシステム（Windows の既定）でも、名前が完全に一致するファイル
        // だけを読む。組版で読んだ画像の一覧（`usedAssets`）が実際のファイル名と食い違わないように、また Web・Linux と
        // 結果をそろえるため
        let dir = temp_dir("case");
        let asset_dir = dir.join("assets");
        fs::create_dir_all(&asset_dir).unwrap();
        fs::write(asset_dir.join("logo.png"), b"png").unwrap();
        let assets = WorkDirAssets::new(asset_dir.clone());

        assert_eq!(assets.read("assets/logo.png").unwrap().as_slice(), b"png");
        for path in ["assets/LOGO.PNG", "assets/Logo.png", "assets/logo.PNG"] {
            assert_eq!(
                assets.read(path),
                Err(TepstError::AssetNotFound {
                    path: path.to_owned()
                }),
                "{path}"
            );
        }

        #[cfg(windows)]
        {
            // 8.3 形式の短い名前でも読めないことを確かめる（03 §3・#532）
            let long_name = "long_asset_name_for_8dot3_test.png";
            let long_path = asset_dir.join(long_name);
            fs::write(&long_path, b"png").unwrap();
            assert_eq!(
                assets
                    .read(&format!("assets/{long_name}"))
                    .unwrap()
                    .as_slice(),
                b"png"
            );
            let output = std::process::Command::new("cmd")
                .args([
                    "/C",
                    &format!("for %I in (\"{}\") do @echo %~snxI", long_path.display()),
                ])
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
            let short_name = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            // 8.3 の検査は、短い名前を作るボリュームでだけ効く（無効なボリュームでは短い名前が元の名前と同じになり、この分岐は飛ばされる）
            if !short_name.is_empty()
                && short_name != long_name
                && fs::metadata(asset_dir.join(&short_name)).is_ok()
            {
                assert_eq!(
                    assets.read(&format!("assets/{short_name}")),
                    Err(TepstError::AssetNotFound {
                        path: format!("assets/{short_name}")
                    }),
                    "{short_name}"
                );
            }
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn falls_back_to_read_dir_when_canonicalize_fails() {
        let dir = temp_dir("fallback");
        let asset_dir = dir.join("assets");
        fs::create_dir_all(&asset_dir).unwrap();
        let file = asset_dir.join("logo.png");
        fs::write(&file, b"png").unwrap();
        let assets = WorkDirAssets::new(asset_dir.clone());

        assert_eq!(
            assets
                .resolve_exact_path(&file, "logo.png", |_| Err(std::io::Error::other(
                    "unsupported"
                )))
                .unwrap(),
            Some(file.clone())
        );
        assert_eq!(
            assets
                .resolve_exact_path(&asset_dir.join("LOGO.PNG"), "LOGO.PNG", |_| Err(
                    std::io::Error::other("unsupported")
                ))
                .unwrap(),
            None
        );
        // NotFound ではフォールバックせず見つからないとする
        assert_eq!(
            assets
                .resolve_exact_path(&file, "logo.png", |_| Err(std::io::Error::from(
                    ErrorKind::NotFound
                )))
                .unwrap(),
            None
        );

        let missing_assets = WorkDirAssets::new(dir.join("missing"));
        let err = missing_assets
            .resolve_exact_path(&dir.join("missing/logo.png"), "logo.png", |_| {
                Err(std::io::Error::other("unsupported"))
            })
            .unwrap_err();
        assert_eq!(err.kind(), ErrorKind::NotFound);

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn does_not_follow_symlinks() {
        let dir = temp_dir("symlink");
        let asset_dir = dir.join("assets");
        fs::create_dir_all(&asset_dir).unwrap();
        let target = dir.join("secret.txt");
        let link = asset_dir.join("a.png");
        fs::write(&target, b"secret").unwrap();

        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &link).unwrap();

        #[cfg(windows)]
        if let Err(error) = std::os::windows::fs::symlink_file(&target, &link) {
            // 開発者モードや権限が無い Windows ではシンボリックリンクを作れないためスキップする
            if error.kind() == ErrorKind::PermissionDenied || error.raw_os_error() == Some(1314) {
                let _ = fs::remove_dir_all(&dir);
                return;
            }
            panic!("failed to create symlink: {error}");
        }

        assert!(matches!(
            WorkDirAssets::new(asset_dir).read("assets/a.png"),
            Err(TepstError::AssetNotFound { .. })
        ));
        let _ = fs::remove_dir_all(&dir);
    }
}
