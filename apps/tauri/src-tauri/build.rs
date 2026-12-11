// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#28)

//! Tauri のビルド処理。

/// JS から呼べるコマンド。ここに書いたものは capabilities で許可しないと呼べない（02 §8 の 7）。
const COMMANDS: &[&str] = &[
    "engine_open",
    "engine_open_document",
    "engine_write_document",
    "engine_preview",
    "engine_check",
    "engine_export_pdf",
    "engine_close",
    "engine_open_math_renderer",
    "engine_render_math",
    "engine_close_math_renderer",
    "engine_check_math",
    "engine_version",
    "platform_save_binary",
    "platform_save_same_name_pdf",
    "platform_open_document",
    "platform_open_associated_file",
    "platform_save_document",
    "platform_create_asset_store",
    "platform_pick_image",
    "platform_import_image",
    "platform_read_asset",
    "platform_list_assets",
    "platform_set_assets_excluded",
    "platform_recent_files",
    "platform_open_recent_file",
    "platform_get_settings",
    "platform_set_settings",
    "platform_set_window_title",
    "platform_set_close_guard",
    "platform_confirm_close",
    "platform_request_close",
    "platform_set_native_menu",
];

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .unwrap_or_else(|error| panic!("Tauri のビルド処理に失敗しました: {error}"));
}
