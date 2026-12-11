// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#28)

//! 開いているセッションの表（03 §5.1）。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tepst_model::{
    CheckOptions, CheckResult, PdfOptions, PreviewOptions, PreviewResult, TepstError, load_options,
};
use tepst_native::{BundledFonts, SystemClock};
use tepst_render::{AssetProvider, PackageProvider, Session};
#[cfg(test)]
use tepst_render::{MemoryAssetProvider, MemoryPackageProvider};

type SharedSession = Arc<Mutex<Session>>;

fn lock_failed<T>(_: PoisonError<T>) -> TepstError {
    TepstError::Internal {
        message: "セッションのロックに失敗しました".to_owned(),
    }
}

/// 開いているセッションの表。
///
/// 外側のロックはセッションの取り出しだけに使い、コンパイル中は保持しない。
pub struct Sessions {
    fonts: Arc<BundledFonts>,
    packages: Arc<dyn PackageProvider>,
    next_id: AtomicU32,
    entries: Mutex<HashMap<u32, SharedSession>>,
}

impl Sessions {
    /// `fonts`（同梱フォント。数式の描画と共有する）と `packages`（`@preview` パッケージ供給）で組むセッションの表を作る。
    pub fn new(fonts: Arc<BundledFonts>, packages: Arc<dyn PackageProvider>) -> Self {
        Self {
            fonts,
            packages,
            next_id: AtomicU32::new(0),
            entries: Mutex::new(HashMap::new()),
        }
    }

    fn table(&self) -> Result<MutexGuard<'_, HashMap<u32, SharedSession>>, TepstError> {
        self.entries.lock().map_err(lock_failed)
    }

    /// `assets` から画像を読むセッションを開き、その ID を返す。同梱フォントを読めなければ、その誤りを返す。
    pub fn open(&self, assets: Arc<dyn AssetProvider>) -> Result<u32, TepstError> {
        let mut session = Session::new(self.fonts.get()?, assets, Arc::clone(&self.packages));
        session.set_clock(Arc::new(SystemClock::new()));
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        self.table()?.insert(id, Arc::new(Mutex::new(session)));
        Ok(id)
    }

    /// 開いているセッションを取り出す。外側のロックはここで放す。
    fn session(&self, session_id: u32) -> Result<SharedSession, TepstError> {
        self.table()?
            .get(&session_id)
            .cloned()
            .ok_or_else(|| not_open(session_id))
    }

    /// 文書の JSON を変換・コンパイルしてプレビューを返す。
    pub fn preview(
        &self,
        session_id: u32,
        doc_json: &str,
        opts_json: &str,
    ) -> Result<PreviewResult, TepstError> {
        let doc = tepst_model::load(doc_json)?;
        let options: PreviewOptions = load_options(opts_json)?;
        let session = self.session(session_id)?;
        let mut session = session.lock().map_err(lock_failed)?;
        session.preview(&doc, &options)
    }

    /// 文書の JSON を変換・コンパイルして、ページ数と診断を返す。
    pub fn check(
        &self,
        session_id: u32,
        doc_json: &str,
        opts_json: &str,
    ) -> Result<CheckResult, TepstError> {
        let doc = tepst_model::load(doc_json)?;
        let options: CheckOptions = load_options(opts_json)?;
        let session = self.session(session_id)?;
        let mut session = session.lock().map_err(lock_failed)?;
        session.check(&doc, &options)
    }

    /// 文書の JSON を変換・コンパイルして PDF のバイト列を返す。
    pub fn export_pdf(
        &self,
        session_id: u32,
        doc_json: &str,
        opts_json: &str,
    ) -> Result<Vec<u8>, TepstError> {
        let doc = tepst_model::load(doc_json)?;
        let options: PdfOptions = load_options(opts_json)?;
        let session = self.session(session_id)?;
        let mut session = session.lock().map_err(lock_failed)?;
        session.export_pdf(&doc, &options)
    }

    /// セッションのロックを持ったまま `run` を実行する（プレビューのコンパイル中を模すテスト用）。
    #[cfg(test)]
    pub fn with_locked_session<T>(
        &self,
        session_id: u32,
        run: impl FnOnce() -> T,
    ) -> Result<T, TepstError> {
        let session = self.session(session_id)?;
        let _guard = session.lock().map_err(lock_failed)?;
        Ok(run())
    }

    /// セッションを破棄する。
    pub fn close(&self, session_id: u32) -> Result<(), TepstError> {
        self.table()?
            .remove(&session_id)
            .map(|_| ())
            .ok_or_else(|| not_open(session_id))
    }
}

fn not_open(session_id: u32) -> TepstError {
    TepstError::Internal {
        message: format!("セッション {session_id} は開かれていません"),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// リポジトリの同梱フォント（`resources/fonts/`）。
    pub(crate) fn test_fonts() -> Arc<BundledFonts> {
        Arc::new(BundledFonts::new(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../resources/fonts"),
        ))
    }

    fn sessions() -> Sessions {
        Sessions::new(test_fonts(), Arc::new(MemoryPackageProvider::new()))
    }

    fn no_assets() -> Arc<dyn AssetProvider> {
        Arc::new(MemoryAssetProvider::new())
    }

    const DOC: &str =
        include_str!("../../../../crates/tepst-model/tests/fixtures/v1/paragraph.json");

    #[test]
    fn poisoned_session_can_be_closed_and_reopened() {
        let sessions = sessions();
        let id = sessions.open(no_assets()).unwrap();
        assert!(
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                sessions
                    .with_locked_session(id, || panic!("コンパイル中の panic を模す"))
                    .unwrap();
            }))
            .is_err()
        );
        assert!(matches!(
            sessions.export_pdf(id, DOC, "{}"),
            Err(TepstError::Internal { .. })
        ));
        sessions.close(id).unwrap();
        assert!(!sessions.table().unwrap().contains_key(&id));
        let reopened = sessions.open(no_assets()).unwrap();
        assert!(
            sessions
                .export_pdf(reopened, DOC, "{}")
                .unwrap()
                .starts_with(b"%PDF-")
        );
    }

    #[test]
    fn exports_pdf_until_closed() {
        let sessions = sessions();
        let id = sessions.open(no_assets()).unwrap();

        assert!(
            sessions
                .export_pdf(id, DOC, "{}")
                .unwrap()
                .starts_with(b"%PDF-")
        );

        sessions.close(id).unwrap();
        assert!(matches!(
            sessions.export_pdf(id, DOC, "{}"),
            Err(TepstError::Internal { .. })
        ));
        assert!(matches!(
            sessions.close(id),
            Err(TepstError::Internal { .. })
        ));
    }

    // 同梱フォントを読めなければ、開くときにその誤りを返す
    #[test]
    fn open_fails_without_fonts() {
        let sessions = Sessions::new(
            Arc::new(BundledFonts::new("missing-fonts".into())),
            Arc::new(MemoryPackageProvider::new()),
        );
        assert!(matches!(
            sessions.open(no_assets()),
            Err(TepstError::Io { .. })
        ));
    }

    #[test]
    fn sessions_read_figures_from_their_assets() {
        let doc = include_str!("../../../../fixtures/documents/figure-en.json");
        let png = include_bytes!(
            "../../../../fixtures/assets/20d31718e3eda244e797a60f6e9da45981d0c7956d9be5ca49ad81a6a9ad222c.png"
        );
        let sessions = sessions();
        let without = sessions.open(no_assets()).unwrap();
        assert!(matches!(
            sessions.export_pdf(without, doc, "{}"),
            Err(TepstError::AssetNotFound { .. })
        ));
        let assets = MemoryAssetProvider::new();
        assets
            .insert(
                "assets/20d31718e3eda244e797a60f6e9da45981d0c7956d9be5ca49ad81a6a9ad222c.png",
                tepst_render::Bytes::new(png.to_vec()),
            )
            .unwrap();
        let with = sessions.open(Arc::new(assets)).unwrap();
        assert!(
            sessions
                .export_pdf(with, doc, "{}")
                .unwrap()
                .starts_with(b"%PDF-")
        );
    }

    #[test]
    fn sessions_compile_cached_preview_package() {
        let dir = std::env::temp_dir().join(format!("tepst-tauri-pkg-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let pkg_dir = dir.join("preview/demo/0.1.0");
        std::fs::create_dir_all(&pkg_dir).unwrap();
        std::fs::write(
            pkg_dir.join("typst.toml"),
            "[package]\nname = \"demo\"\nversion = \"0.1.0\"\nentrypoint = \"lib.typ\"\n",
        )
        .unwrap();
        std::fs::write(pkg_dir.join("lib.typ"), "#let hello = \"from cache\"\n").unwrap();

        let cache = Arc::new(tepst_native::PackageCache::new(dir.clone()));
        let sessions = Sessions::new(test_fonts(), cache);
        let id = sessions.open(no_assets()).unwrap();
        let mut parsed: serde_json::Value = serde_json::from_str(DOC).unwrap();
        parsed["body"] = serde_json::json!([{
            "type": "rawTypst",
            "id": "r1",
            "src": "#import \"@preview/demo:0.1.0\": hello\n#hello"
        }]);
        let doc = parsed.to_string();
        let check = sessions.check(id, &doc, r#"{"generation":1}"#).unwrap();
        assert_eq!(check.diagnostics, Vec::new());
        assert_eq!(check.page_count, Some(1));
        assert!(
            sessions
                .export_pdf(id, &doc, "{}")
                .unwrap()
                .starts_with(b"%PDF-")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn each_open_gets_new_id() {
        let sessions = sessions();
        assert_ne!(
            sessions.open(no_assets()).unwrap(),
            sessions.open(no_assets()).unwrap()
        );
    }

    #[test]
    fn invalid_document_is_error() {
        let sessions = sessions();
        let id = sessions.open(no_assets()).unwrap();
        assert!(matches!(
            sessions.export_pdf(id, r#"{"schemaVersion":9,"body":[]}"#, "{}"),
            Err(TepstError::UnsupportedSchema { found: 9, max: 1 })
        ));
    }

    #[test]
    fn previews_and_checks_with_options() {
        let sessions = sessions();
        let id = sessions.open(no_assets()).unwrap();

        let preview = sessions
            .preview(id, DOC, r#"{"generation":3,"isFullRefresh":false}"#)
            .unwrap();
        assert_eq!(preview.generation, 3);
        assert_eq!(preview.pages.len(), 1);
        assert!(preview.pages[0].svg.is_some());

        let check = sessions.check(id, DOC, r#"{"generation":4}"#).unwrap();
        assert_eq!(check.generation, 4);
        assert_eq!(check.page_count, Some(1));

        // オプションの誤りは呼び出し側の誤りなので Internal
        assert!(matches!(
            sessions.check(id, DOC, "{}"),
            Err(TepstError::Internal { .. })
        ));
        assert!(matches!(
            sessions.export_pdf(id, DOC, r#"{"unknown":1}"#),
            Err(TepstError::Internal { .. })
        ));
    }
}
