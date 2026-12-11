// 初版: Codex / GPT-6.2 Sol / 2026-12-02 (#123)

use std::sync::Arc;

use js_sys::Uint8Array;
use tepst_model::TepstError;
use tepst_render::StaticFontProvider;
use wasm_bindgen::prelude::*;

use crate::to_js_error;

/// Worker が読み込んだ同梱フォント。組版と数式の描画で同じフォントを共有する。
#[wasm_bindgen]
pub struct Fonts(pub(crate) Arc<StaticFontProvider>);

#[wasm_bindgen]
impl Fonts {
    /// ファイル名順に並んだフォントのバイト列からフォントの一覧を作る。
    ///
    /// # Errors
    ///
    /// 組版に必要なファミリが欠けていれば `{ code: "INTERNAL", .. }` を投げる。
    pub fn load(files: Vec<Uint8Array>) -> Result<Fonts, JsValue> {
        let fonts = StaticFontProvider::from_data(files.into_iter().map(|file| file.to_vec()));
        let missing = fonts.missing_required_families();
        if !missing.is_empty() {
            return Err(to_js_error(&TepstError::Internal {
                message: format!("同梱フォントに {} がありません", missing.join("・")),
            }));
        }
        Ok(Self(Arc::new(fonts)))
    }
}
