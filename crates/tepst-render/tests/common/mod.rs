// 初版: Claude Code / Opus 5.5 / 2026-11-18 (#122)

//! 結合テストで共有する補助。

use std::path::Path;
use std::sync::Arc;

use tepst_render::StaticFontProvider;

/// 同梱フォント（`resources/fonts/`。03 §3.3）。デスクトップのアプリ（`tepst-native` の `load_fonts`）と
/// 同じく、フォントファイルを名前の順に読む。
pub fn bundled_fonts() -> Arc<StaticFontProvider> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../resources/fonts");
    let mut paths: Vec<_> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .map(|entry| entry.unwrap_or_else(|e| panic!("{e}")).path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "otf" || extension == "ttf")
        })
        .collect();
    paths.sort();
    Arc::new(StaticFontProvider::from_data(paths.iter().map(|path| {
        std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
    })))
}
