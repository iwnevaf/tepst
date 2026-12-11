// 初版: Claude Code / claude-opus-5-5 / 2026-11-10 (#126)

//! 開いている数式の描画のエンジンの表（03 §5.1）。
//!
//! セッションの表（`sessions.rs`）と別の表・別のロックで持ち、プレビューのコンパイル中でも数式を描けるようにする。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tepst_model::{MathRenderRequest, MathRenderResult, TepstError, load_options};
use tepst_native::BundledFonts;
use tepst_render::MathEngine;

type SharedMathEngine = Arc<Mutex<MathEngine>>;

fn lock_failed<T>(_: PoisonError<T>) -> TepstError {
    TepstError::Internal {
        message: "数式の描画のロックに失敗しました".to_owned(),
    }
}

/// 開いている数式の描画のエンジンの表。
///
/// 外側のロックはエンジンの取り出しだけに使い、描画中は保持しない。
pub struct MathRenderers {
    fonts: Arc<BundledFonts>,
    next_id: AtomicU32,
    renderers: Mutex<HashMap<u32, SharedMathEngine>>,
}

impl MathRenderers {
    /// `fonts`（同梱フォント。セッションと共有する）で描くエンジンの表を作る。
    pub fn new(fonts: Arc<BundledFonts>) -> Self {
        Self {
            fonts,
            next_id: AtomicU32::new(0),
            renderers: Mutex::new(HashMap::new()),
        }
    }

    fn table(&self) -> Result<MutexGuard<'_, HashMap<u32, SharedMathEngine>>, TepstError> {
        self.renderers.lock().map_err(lock_failed)
    }

    /// エンジンを開き、その ID を返す。同梱フォントを読めなければ、その誤りを返す。
    pub fn open(&self) -> Result<u32, TepstError> {
        let engine = MathEngine::new(self.fonts.get()?);
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        self.table()?.insert(id, Arc::new(Mutex::new(engine)));
        Ok(id)
    }

    /// `MathRenderRequest` の JSON を描画する。
    pub fn render(
        &self,
        renderer_id: u32,
        request_json: &str,
    ) -> Result<MathRenderResult, TepstError> {
        let request: MathRenderRequest = load_options(request_json)?;
        let engine = self
            .table()?
            .get(&renderer_id)
            .cloned()
            .ok_or_else(|| not_open(renderer_id))?;
        let mut engine = engine.lock().map_err(lock_failed)?;
        engine.render(&request)
    }

    /// エンジンを破棄する。
    pub fn close(&self, renderer_id: u32) -> Result<(), TepstError> {
        self.table()?
            .remove(&renderer_id)
            .map(|_| ())
            .ok_or_else(|| not_open(renderer_id))
    }
}

fn not_open(renderer_id: u32) -> TepstError {
    TepstError::Internal {
        message: format!("数式の描画 {renderer_id} は開かれていません"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::Sessions;
    use crate::sessions::tests::test_fonts;

    fn renderers() -> MathRenderers {
        MathRenderers::new(test_fonts())
    }

    const REQUEST: &str = r#"{"src":"x^2","syntax":"typst","mode":"inline","style":{"font":["XITS","Noto Serif JP"],"size":"10.5pt","lang":"en","leading":"1.0em"}}"#;

    #[test]
    fn poisoned_renderer_can_be_closed_and_reopened() {
        let renderers = renderers();
        let id = renderers.open().unwrap();
        let engine = renderers.table().unwrap().get(&id).unwrap().clone();
        assert!(
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _guard = engine.lock().unwrap();
                panic!("描画中の panic を模す");
            }))
            .is_err()
        );
        assert!(matches!(
            renderers.render(id, REQUEST),
            Err(TepstError::Internal { .. })
        ));
        renderers.close(id).unwrap();
        assert!(!renderers.table().unwrap().contains_key(&id));
        let reopened = renderers.open().unwrap();
        assert!(matches!(
            renderers.render(reopened, REQUEST).unwrap(),
            MathRenderResult::Rendered { .. }
        ));
    }

    #[test]
    fn renders_until_closed() {
        let renderers = renderers();
        let id = renderers.open().unwrap();
        assert!(matches!(
            renderers.render(id, REQUEST).unwrap(),
            MathRenderResult::Rendered { .. }
        ));
        // 式の誤りは Err にしない
        let failed = REQUEST.replace("x^2", "#x");
        assert!(matches!(
            renderers.render(id, &failed).unwrap(),
            MathRenderResult::Failed { .. }
        ));
        // 要求の誤りは呼び出し側の誤りなので Internal
        assert!(matches!(
            renderers.render(id, "{}"),
            Err(TepstError::Internal { .. })
        ));

        renderers.close(id).unwrap();
        assert!(matches!(
            renderers.render(id, REQUEST),
            Err(TepstError::Internal { .. })
        ));
        assert!(matches!(
            renderers.close(id),
            Err(TepstError::Internal { .. })
        ));
    }

    // セッションのロックを持っている間（プレビューのコンパイル中）でも描ける
    #[test]
    fn renders_while_session_is_locked() {
        let sessions = Sessions::new(
            test_fonts(),
            Arc::new(tepst_render::MemoryPackageProvider::new()),
        );
        let session_id = sessions
            .open(Arc::new(tepst_render::MemoryAssetProvider::new()))
            .unwrap();
        let renderers = renderers();
        let renderer_id = renderers.open().unwrap();

        let result = sessions
            .with_locked_session(session_id, || renderers.render(renderer_id, REQUEST))
            .unwrap();
        assert!(matches!(result, Ok(MathRenderResult::Rendered { .. })));
    }
}
