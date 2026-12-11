// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#16)

//! Web 版のための wasm-bindgen バインディング（Web Worker 上で動く）。
//!
//! 型変換と I/O の橋渡しだけを行い、変換・組版のロジックは書かない。
//! 公開する名前は `docs/03_rust_engine.md` §5 の表にそろえる。

mod clock;
mod fonts;
mod id_source;

use std::sync::Arc;

use serde::Serialize;
use tepst_model::{
    CheckOptions, ErrorPayload, MathCheckRequest, MathRenderRequest, PdfOptions, PreviewOptions,
    TepstError, load_options,
};
use tepst_render::{Bytes, MathEngine, MemoryAssetProvider, MemoryPackageProvider, Session};
use wasm_bindgen::prelude::*;

pub use clock::WebClock;
pub use fonts::Fonts;
pub use id_source::WebIdSource;

/// `TepstError` を TS の `{ code, message, detail? }` にする。
fn to_js_error(error: &TepstError) -> JsValue {
    serde_wasm_bindgen::to_value(&ErrorPayload::from(error))
        .unwrap_or_else(|_| JsValue::from_str(&error.to_string()))
}

/// 結果を JS の通常のオブジェクトにする（JS の `Map` にしない。03 §5.3）。
fn to_js_value(value: &impl Serialize) -> Result<JsValue, JsValue> {
    value
        .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
        .map_err(|error| {
            to_js_error(&TepstError::Internal {
                message: error.to_string(),
            })
        })
}

/// ファイルの文書を開き、ID の修復と外部ツールの検知を行う。
///
/// # Errors
///
/// 文書や形式が不正なとき、または ID を生成できないときにエラーを返す。
#[wasm_bindgen(js_name = openDocument)]
pub fn open_document(text: &str, format: JsValue) -> Result<JsValue, JsValue> {
    let format = serde_wasm_bindgen::from_value(format).map_err(|error| {
        to_js_error(&TepstError::Internal {
            message: error.to_string(),
        })
    })?;
    let opened = tepst_model::open_document(text, format, &mut WebIdSource)
        .map_err(|error| to_js_error(&error))?;
    // 文書は JSON の文字列にしてから `JSON.parse` で JS の値にする。`serde-wasm-bindgen` は
    // ±(2^53−1) を超える整数を JS の数にできずに失敗するので、未知のノードやプラグインの `attrs` に
    // 大きな整数があると開けなくなる。`JSON.parse` は Electron・Tauri と同じく double に丸める（05 §4.2。#156）
    let json = serde_json::to_string(&opened).map_err(|error| {
        to_js_error(&TepstError::Internal {
            message: error.to_string(),
        })
    })?;
    js_sys::JSON::parse(&json).map_err(|_| {
        to_js_error(&TepstError::Internal {
            message: "開いた文書を JS の値にできません".into(),
        })
    })
}

/// 文書を正規形の JSON に書き出す。
///
/// # Errors
///
/// 文書や形式が不正なときにエラーを返す。
#[wasm_bindgen(js_name = writeDocument)]
pub fn write_document(text: &str, format: JsValue) -> Result<String, JsValue> {
    let format = serde_wasm_bindgen::from_value(format).map_err(|error| {
        to_js_error(&TepstError::Internal {
            message: error.to_string(),
        })
    })?;
    let document = tepst_model::load(text).map_err(|error| to_js_error(&error))?;
    tepst_model::write_canonical(&document, format).map_err(|error| to_js_error(&error))
}

/// 実行中の Tepst エンジンの版とビルド識別子を `EngineVersion` で返す。
///
/// # Errors
///
/// JS オブジェクトへの変換に失敗したときは `{ code, message, detail? }` を投げる。
#[wasm_bindgen(js_name = engineVersion)]
pub fn engine_version() -> Result<JsValue, JsValue> {
    to_js_value(&tepst_render::engine_version())
}

/// `MathCheckRequest` の JSON の数式の書き方だけを検査して、`MathCheckResult` を返す（03 §2.7）。コンパイルはしない。
///
/// # Errors
///
/// 要求の読み込みに失敗したときは `{ code, message, detail? }` を投げる。式の誤りは投げずに、結果の `invalid` で返す。
#[wasm_bindgen(js_name = checkMath)]
pub fn check_math(request_json: &str) -> Result<JsValue, JsValue> {
    let request: MathCheckRequest =
        load_options(request_json).map_err(|error| to_js_error(&error))?;
    let result = tepst_render::check_math(&request).map_err(|error| to_js_error(&error))?;
    to_js_value(&result)
}

/// コンパイルセッション。画像などのアセットは、セッションごとのメモリに置く（02 §3）。
#[wasm_bindgen]
pub struct Engine {
    session: Session,
    assets: Arc<MemoryAssetProvider>,
}

#[wasm_bindgen]
impl Engine {
    /// セッションを作る。`store_id` は `EngineInit.assets` のトークンで、Web には置き場が無い
    /// （Phase 2 まで `capabilities.images` が `false`。04 §2.1）ので、渡されたら `INTERNAL` を投げる。
    ///
    /// # Errors
    ///
    /// `store_id` を渡したときは `{ code: "INTERNAL", .. }` を投げる。
    #[allow(
        clippy::needless_pass_by_value,
        reason = "wasm-bindgen の引数は値で受け取る"
    )]
    pub fn open(fonts: &Fonts, store_id: Option<String>) -> Result<Engine, JsValue> {
        if store_id.is_some() {
            return Err(to_js_error(&TepstError::Internal {
                message: "Web 版では画像の置き場に結び付いたセッションを開けません".to_owned(),
            }));
        }
        let assets = Arc::new(MemoryAssetProvider::new());
        let mut session = Session::new(
            Arc::clone(&fonts.0) as Arc<dyn tepst_render::FontProvider>,
            Arc::clone(&assets) as Arc<dyn tepst_render::AssetProvider>,
            Arc::new(MemoryPackageProvider::new()),
        );
        session.set_clock(Arc::new(WebClock));
        Ok(Self { session, assets })
    }

    /// 画像などのアセットを `path`（`assets/<ファイル名>`）に置く。同じパスがあれば置き換える。
    ///
    /// Worker の中だけで使い、`EngineApi` には出さない（iwnevaf 決定 / 2026-11-18 / #268）。
    /// Phase 2 で Web の Platform 実装が使う。今は契約テストだけが使う。
    ///
    /// # Errors
    ///
    /// `path` がアセットのパスの形でなければ `{ code: "INTERNAL", .. }` を投げる。
    #[wasm_bindgen(js_name = putAsset)]
    pub fn put_asset(&self, path: &str, data: Vec<u8>) -> Result<(), JsValue> {
        self.assets
            .insert(path, Bytes::new(data))
            .map_err(|error| to_js_error(&error))
    }

    /// 文書の JSON を変換・コンパイルして、プレビュー（`PreviewResult`）を返す。
    ///
    /// # Errors
    ///
    /// 文書かオプションの読み込みに失敗したときは `{ code, message, detail? }` を投げる。
    /// コンパイルエラーは投げずに `diagnostics` に入る。
    pub fn preview(&mut self, doc_json: &str, opts_json: &str) -> Result<JsValue, JsValue> {
        let doc = tepst_model::load(doc_json).map_err(|error| to_js_error(&error))?;
        let options: PreviewOptions =
            load_options(opts_json).map_err(|error| to_js_error(&error))?;
        let result = self
            .session
            .preview(&doc, &options)
            .map_err(|error| to_js_error(&error))?;
        to_js_value(&result)
    }

    /// 文書の JSON を変換・コンパイルして、`check` の結果（`CheckResult`）を返す。
    ///
    /// # Errors
    ///
    /// 文書かオプションの読み込みに失敗したときは `{ code, message, detail? }` を投げる。
    /// コンパイルエラーは投げずに `diagnostics` に入る。
    pub fn check(&mut self, doc_json: &str, opts_json: &str) -> Result<JsValue, JsValue> {
        let doc = tepst_model::load(doc_json).map_err(|error| to_js_error(&error))?;
        let options: CheckOptions = load_options(opts_json).map_err(|error| to_js_error(&error))?;
        let result = self
            .session
            .check(&doc, &options)
            .map_err(|error| to_js_error(&error))?;
        to_js_value(&result)
    }

    /// 文書の JSON を変換・コンパイルして PDF のバイト列を返す。
    ///
    /// # Errors
    ///
    /// 文書かオプションの読み込みか、コンパイルに失敗したときは `{ code, message, detail? }` を投げる。
    #[wasm_bindgen(js_name = exportPdf)]
    pub fn export_pdf(&mut self, doc_json: &str, opts_json: &str) -> Result<Vec<u8>, JsValue> {
        let doc = tepst_model::load(doc_json).map_err(|error| to_js_error(&error))?;
        let options: PdfOptions = load_options(opts_json).map_err(|error| to_js_error(&error))?;
        self.session
            .export_pdf(&doc, &options)
            .map_err(|error| to_js_error(&error))
    }

    /// セッションを破棄する。`self` を消費するので、JS 側の `free()` も兼ねる。
    pub fn close(self) {}
}

/// 数式の描画（03 §3.6）。同じ Worker で動くので、プレビューとは直列になる（03 §5.3）。
#[wasm_bindgen]
pub struct MathRenderer {
    engine: MathEngine,
}

#[wasm_bindgen]
impl MathRenderer {
    /// 数式の描画のエンジンを作る。
    #[must_use]
    pub fn open(fonts: &Fonts) -> Self {
        Self {
            engine: MathEngine::new(Arc::clone(&fonts.0) as Arc<dyn tepst_render::FontProvider>),
        }
    }

    /// `MathRenderRequest` の JSON を描画して、`MathRenderResult` を返す。
    ///
    /// # Errors
    ///
    /// 要求の読み込みに失敗したときと、エンジン自体の失敗は `{ code, message, detail? }` を投げる。
    /// 式の誤りは投げずに、結果の `failed` で返す。
    pub fn render(&mut self, request_json: &str) -> Result<JsValue, JsValue> {
        let request: MathRenderRequest =
            load_options(request_json).map_err(|error| to_js_error(&error))?;
        let result = self
            .engine
            .render(&request)
            .map_err(|error| to_js_error(&error))?;
        to_js_value(&result)
    }

    /// エンジンを破棄する。`self` を消費するので、JS 側の `free()` も兼ねる。
    pub fn close(self) {}
}
