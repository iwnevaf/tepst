// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#104)

//! Web 版の `id` の生成器（`docs/05_document_model.md` §4.3）。
//!
//! 時刻は `Date.now()`、乱数は `crypto.getRandomValues()` から得る。どちらも Web Worker で使える
//! （`crypto.getRandomValues()` は `crypto.randomUUID()` と違い、安全なコンテキストでなくても使える）。
//! `id` の組み立てと印の計算は `tepst-model` が行い、ここは時刻と乱数を渡すだけである。
//! 依存を増やさないように、`js-sys` などは使わず、必要な 2 つの関数だけを宣言する。

use tepst_model::{IdSource, TepstError};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    /// `Date.now()`。
    #[wasm_bindgen(js_namespace = Date, js_name = now)]
    fn date_now() -> f64;

    /// `crypto.getRandomValues()`。`&mut [u8]` は JS の `Uint8Array` として渡り、呼んだ後に書き戻される。
    #[wasm_bindgen(js_namespace = crypto, js_name = getRandomValues, catch)]
    fn get_random_values(bytes: &mut [u8]) -> Result<(), JsValue>;
}

/// `Date.now()` と `crypto.getRandomValues()` を使う `id` の生成器。
///
/// `open_document` のバインディング（#105）から使う。
#[derive(Debug, Default, Clone, Copy)]
pub struct WebIdSource;

impl IdSource for WebIdSource {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "Date.now() は 0 以上 2^53 未満の整数のミリ秒。負の値と NaN は `as` で 0 になる"
    )]
    fn unix_millis(&mut self) -> u64 {
        date_now() as u64
    }

    fn fill_random(&mut self, bytes: &mut [u8]) -> Result<(), TepstError> {
        get_random_values(bytes).map_err(|error| TepstError::Internal {
            message: format!("乱数を得られませんでした: {error:?}"),
        })
    }
}
