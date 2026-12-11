// 初版: Claude Code / claude-opus-5-5 / 2026-11-09 (#120)

//! Web 版の時計（`tepst-render` の `Clock`。`docs/03_rust_engine.md` §3）。
//!
//! `performance.now()` を使う。Web Worker と Node（契約テスト）の両方で使える。
//! `id_source.rs` と同じく、依存を増やさないように `js-sys` は使わず、関数だけを宣言する。

use tepst_render::Clock;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    /// `performance.now()`。
    #[wasm_bindgen(js_namespace = performance, js_name = now)]
    fn performance_now() -> f64;
}

/// `performance.now()` で経過時間を測る時計。
#[derive(Debug, Default, Clone, Copy)]
pub struct WebClock;

impl Clock for WebClock {
    fn now_ms(&self) -> f64 {
        performance_now()
    }
}
