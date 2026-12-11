// 初版: Claude Code / Opus 5.5 / 2026-11-18 (#122)

//! 同梱フォントの読み込み（`docs/03_rust_engine.md` §3.3）。
//!
//! アプリのリソース（正本は `resources/fonts/`）にあるフォントファイルを読み、`tepst-render` の
//! `StaticFontProvider` にする。ディレクトリのパスは呼び出し側（Tauri・Electron の main）が渡す。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tepst_model::TepstError;
use tepst_render::StaticFontProvider;

/// フォントファイルとして読む拡張子（小文字にして比べる）。ほかのファイル（ライセンスなど）は読まない。
const FONT_EXTENSIONS: &[&str] = &["otf", "ttf", "otc", "ttc"];

/// `dir` の直下のフォントファイルをすべて読む。
///
/// ファイルの名前の順に読む。フォントの並び（`FontBook` の順）は Typst の代わりのフォントの選び方に効くので、
/// 同じディレクトリからは毎回同じ順にする（03 §3.4）。サブディレクトリは読まない。
///
/// # Errors
///
/// ディレクトリかファイルを読めないときは `TepstError::Io` を返す。フォントが 1 つも読めないとき、または
/// 組版に要るフォント（`tepst_render::required_font_families`。既定のフォントと数式のフォント）が欠けている
/// ときは `TepstError::Internal` を返す（配布物が壊れている）。
pub fn load_fonts(dir: &Path) -> Result<StaticFontProvider, TepstError> {
    let entries = fs::read_dir(dir).map_err(|error| io_error(dir, &error))?;
    let mut paths: Vec<PathBuf> = Vec::new();
    for entry in entries {
        let path = entry.map_err(|error| io_error(dir, &error))?.path();
        if path.is_file() && is_font_file(&path) {
            paths.push(path);
        }
    }
    paths.sort();
    let mut data = Vec::with_capacity(paths.len());
    for path in &paths {
        data.push(fs::read(path).map_err(|error| io_error(path, &error))?);
    }
    let fonts = StaticFontProvider::from_data(data);
    if fonts.is_empty() {
        return Err(TepstError::Internal {
            message: format!("同梱フォントが見つかりません: {}", dir.display()),
        });
    }
    // 既定のフォントと数式のフォントが欠けた（ファイルが無い・壊れている）配布物は、セッションを開けても
    // 文書や数式を正しく組めないので、誤りにする（#122 のレビュー）
    let missing = fonts.missing_required_families();
    if !missing.is_empty() {
        return Err(TepstError::Internal {
            message: format!(
                "同梱フォントに {} がありません: {}",
                missing.join("・"),
                dir.display()
            ),
        });
    }
    Ok(fonts)
}

fn is_font_file(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| FONT_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str()))
}

fn io_error(path: &Path, error: &std::io::Error) -> TepstError {
    TepstError::Io {
        message: format!("同梱フォントを読めません: {}: {error}", path.display()),
    }
}

/// 同梱フォントを初めて使うときに 1 回だけ読み、セッションと数式の描画で共有する。
///
/// 読めなかったときは結果を覚えず、次に使うときに読み直す。
#[derive(Debug)]
pub struct BundledFonts {
    dir: PathBuf,
    loaded: Mutex<Option<Arc<StaticFontProvider>>>,
}

impl BundledFonts {
    /// `dir`（同梱フォントのディレクトリ）から読むものを作る。ここではまだ読まない。
    #[must_use]
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            loaded: Mutex::new(None),
        }
    }

    /// 同梱フォント。初めて呼んだときに読む。
    ///
    /// # Errors
    ///
    /// [`load_fonts`] と同じ。ロックが poison していたら `TepstError::Internal` を返す。
    pub fn get(&self) -> Result<Arc<StaticFontProvider>, TepstError> {
        let mut loaded = self.loaded.lock().map_err(|_| TepstError::Internal {
            message: "同梱フォントのロックに失敗しました".to_owned(),
        })?;
        if let Some(fonts) = loaded.as_ref() {
            return Ok(Arc::clone(fonts));
        }
        let fonts = Arc::new(load_fonts(&self.dir)?);
        *loaded = Some(Arc::clone(&fonts));
        Ok(fonts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resources() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/fonts")
    }

    #[test]
    fn loads_bundled_fonts_in_name_order() {
        let fonts = load_fonts(&resources()).unwrap();
        // 13 ファイル（ライセンスのファイルは読まない）
        assert_eq!(fonts.len(), 13);
        let again = load_fonts(&resources()).unwrap();
        assert_eq!(fonts.len(), again.len());
    }

    #[test]
    fn missing_directory_is_io_error() {
        let error = load_fonts(&resources().join("missing")).unwrap_err();
        assert!(matches!(error, TepstError::Io { .. }), "{error:?}");
    }

    #[test]
    fn directory_without_fonts_is_internal_error() {
        let dir = std::env::temp_dir().join(format!("tepst-fonts-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("LICENSE.txt"), "license").unwrap();
        fs::write(dir.join("broken.otf"), "not a font").unwrap();
        let error = load_fonts(&dir).unwrap_err();
        fs::remove_dir_all(&dir).unwrap();
        assert!(matches!(error, TepstError::Internal { .. }), "{error:?}");
    }

    /// `dir` に同梱フォントのうち `names` のファイルを写した一時ディレクトリを作る。
    fn temp_fonts(test: &str, names: &[&str]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tepst-fonts-{test}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for name in names {
            fs::copy(resources().join(name), dir.join(name)).unwrap();
        }
        dir
    }

    const REQUIRED_FILES: &[&str] = &[
        "XITS-Regular.otf",
        "XITSMath-Regular.otf",
        "NotoSerifJP-Regular.otf",
    ];

    // 数式のフォントなど、組版に要るフォントが欠けた配布物は誤りにする（#122 のレビュー）
    #[test]
    fn missing_required_fonts_are_internal_error() {
        let dir = temp_fonts("required", &["XITS-Regular.otf", "NotoSerifJP-Regular.otf"]);
        // 数式のフォントのファイルが壊れている
        fs::write(dir.join("XITSMath-Regular.otf"), "broken").unwrap();
        let error = load_fonts(&dir).unwrap_err();
        fs::remove_dir_all(&dir).unwrap();
        match error {
            TepstError::Internal { message } => assert!(message.contains("XITS Math"), "{message}"),
            other => panic!("{other:?}"),
        }
    }

    // 読めなかったときは覚えず、同じインスタンスで、フォントを置いた後の呼び出しが成功する
    #[test]
    fn bundled_fonts_are_loaded_once_and_retried_after_failure() {
        let dir = temp_fonts("retry", &[]);
        let fonts = BundledFonts::new(dir.clone());
        assert!(fonts.get().is_err());
        for name in REQUIRED_FILES {
            fs::copy(resources().join(name), dir.join(name)).unwrap();
        }
        let first = fonts.get().unwrap();
        let second = fonts.get().unwrap();
        fs::remove_dir_all(&dir).unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        assert_eq!(first.missing_required_families(), Vec::<String>::new());
    }
}
