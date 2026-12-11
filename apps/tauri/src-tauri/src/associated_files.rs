// 初版: Codex / GPT-6.2 Sol / 2026-11-26 (#142)

//! Windows のファイル関連付けで渡されたパスを、画面が受け取るまで保持する。

use std::collections::VecDeque;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[cfg(windows)]
use tauri::{AppHandle, Manager as _};
use tauri::{Emitter as _, WebviewWindow};
use tepst_native::PACKAGE_EXTENSION;

const PENDING_EVENT: &str = "tepst://associated-file-pending";

#[derive(Default)]
pub struct AssociatedFiles(Mutex<VecDeque<PathBuf>>);

impl AssociatedFiles {
    pub fn from_current_launch() -> Self {
        Self(Mutex::new(
            std::env::current_dir()
                .ok()
                .map_or_else(VecDeque::new, |cwd| {
                    launch_paths(std::env::args_os().skip(1), &cwd).collect()
                }),
        ))
    }

    /// 続きがあれば次の読み込みを促す。今回のファイルを開けなくても後続の要求は残る。
    pub fn take_next(&self, window: &WebviewWindow) -> Option<PathBuf> {
        let (next, has_more) = {
            let mut paths = self.0.lock().ok()?;
            let next = paths.pop_front();
            (next, !paths.is_empty())
        };
        if has_more {
            let _ = window.emit(PENDING_EVENT, ());
        }
        next
    }
}

fn launch_paths<T: AsRef<OsStr>>(
    args: impl IntoIterator<Item = T>,
    cwd: &Path,
) -> impl Iterator<Item = PathBuf> {
    args.into_iter().filter_map(move |arg| {
        let arg = arg.as_ref();
        let path = Path::new(arg);
        if arg.to_string_lossy().starts_with('-')
            || !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case(PACKAGE_EXTENSION))
        {
            return None;
        }
        let path = cwd.join(path);
        path.is_absolute().then_some(path)
    })
}

#[cfg(windows)]
pub fn forward_launch(app: &AppHandle, args: Vec<String>, cwd: &str) {
    let has_pending = app
        .state::<AssociatedFiles>()
        .0
        .lock()
        .is_ok_and(|mut paths| {
            paths.extend(launch_paths(args.into_iter().skip(1), Path::new(cwd)));
            !paths.is_empty()
        });
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
        if has_pending {
            let _ = window.emit(PENDING_EVENT, ());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_paths_preserve_spaces_and_order() {
        let cwd = std::env::temp_dir();
        let args = [
            "--ignore.tepst",
            "日本語の 文書.TEPST",
            "ignore.txt",
            "次.tepst",
        ];
        let paths: Vec<_> = launch_paths(args, &cwd).collect();
        assert_eq!(paths, [cwd.join(args[1]), cwd.join(args[3])]);
    }
}
