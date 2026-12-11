// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#28)

//! Windows 版の起動処理。

// リリースビルドでコンソールの窓を出さない
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod associated_files;
mod commands;
mod math_renderers;
mod native_menu;
mod sessions;

use std::sync::Arc;

use tauri::RunEvent;
use tepst_native::{BundledFonts, DocumentFiles};

/// アプリのリソースの中の同梱フォントのディレクトリ（`tauri.conf.json` の `bundle.resources` で
/// `resources/fonts/` を写す先）。
const FONTS_DIR: &str = "fonts";

fn main() -> tauri::Result<()> {
    let files = Arc::new(
        DocumentFiles::in_temp_dir().map_err(|error| std::io::Error::other(error.to_string()))?,
    );
    let context = tauri::generate_context!();
    // 同梱フォントは初めてセッションか数式の描画を開くときに読む（03 §3.3）。開発中は tauri-build が
    // `target/<profile>/fonts/` に写したものを読む
    let resource_dir =
        tauri::utils::platform::resource_dir(context.package_info(), &tauri::Env::default())
            .map_err(|error| std::io::Error::other(error.to_string()))?;
    let fonts = Arc::new(BundledFonts::new(resource_dir.join(FONTS_DIR)));
    let app = commands::builder(Arc::clone(&files), fonts).build(context)?;
    app.run(move |_handle, event| {
        // 開いた文書のアセットを展開した作業ディレクトリを消す（03 §5.1）
        if let RunEvent::Exit = event {
            files.remove_work_dirs();
        }
    });
    Ok(())
}
