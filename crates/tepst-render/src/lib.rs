// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#16)

//! Typst のコンパイルと PDF / SVG の出力。
//!
//! `typst::World` を実装し、フォント・アセット・パッケージはトレイト経由で外から注入する。
//! WASM 互換を保つ（`std::fs`・スレッド・ネットワーク・OS API を使わない）。

#![forbid(unsafe_code)]

mod math;
mod output;
mod preview_image;
mod provider;
mod session;
mod world;

pub use math::{MathEngine, check_math};
pub use preview_image::{MAX_EDITOR_IMAGE_EDGE, PreviewImageCache};
pub use provider::{
    AssetProvider, Clock, FontProvider, MemoryAssetProvider, MemoryPackageProvider, PackageFiles,
    PackageProvider, StaticFontProvider, is_asset_path, required_font_families,
};
pub use session::{DEFAULT_EVICT_MAX_AGE, Session};
/// `AssetProvider` が返すバイト列の型（Typst のもの）。
pub use typst::foundations::Bytes;
/// `PackageProvider` が受け取るパッケージ識別子・マニフェストの型（Typst のもの）。
pub use typst::syntax::package::{PackageManifest, PackageSpec, PackageVersion};

/// ビルドした Tepst エンジンの crate の版（03 §5）。
pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");

/// ビルドした Tepst エンジンのビルド識別子（03 §5、#397）。取得できない環境では `None`。
pub const ENGINE_BUILD_ID: Option<&str> = option_env!("TEPST_ENGINE_BUILD_ID");

/// 実行中の Tepst エンジンの版とビルド識別子を返す（03 §5、#392・#397）。
#[must_use]
pub fn engine_version() -> tepst_model::EngineVersion {
    tepst_model::EngineVersion {
        version: ENGINE_VERSION.to_owned(),
        build_id: ENGINE_BUILD_ID.map(str::to_owned),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_version_includes_pkg_version_and_valid_build_id() {
        let info = engine_version();
        assert_eq!(info.version, ENGINE_VERSION);
        if let Some(build_id) = info.build_id {
            let hex_part = build_id.strip_suffix("-dirty").unwrap_or(&build_id);
            assert_eq!(hex_part.len(), 8);
            assert!(
                hex_part
                    .chars()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            );
        }
    }
}
