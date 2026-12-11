// 初版: Codex / gpt-6.1-sol / 2026-11-11 (#207)

//! poison した内部状態を再利用せず破棄する。

use std::sync::{Mutex, PoisonError};

/// 実行中の処理を待ち、panic の途中状態も含めて破棄する。
pub(crate) fn discard<T>(state: &Mutex<Option<T>>) {
    state.lock().unwrap_or_else(PoisonError::into_inner).take();
}

#[cfg(test)]
mod tests {
    use std::panic::{AssertUnwindSafe, catch_unwind};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    struct Resource(Arc<AtomicUsize>);

    impl Drop for Resource {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    #[test]
    fn discards_poisoned_state_once_without_restoring_access() {
        let drops = Arc::new(AtomicUsize::new(0));
        let state = Mutex::new(Some(Resource(Arc::clone(&drops))));
        assert!(
            catch_unwind(AssertUnwindSafe(|| {
                let _guard = state.lock().unwrap();
                panic!("処理中の panic を模す");
            }))
            .is_err()
        );
        assert!(state.is_poisoned());
        discard(&state);
        assert_eq!(drops.load(Ordering::SeqCst), 1);
        assert!(
            state
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .is_none()
        );
        assert!(state.is_poisoned());
        discard(&state);
        assert_eq!(drops.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn discards_healthy_state_and_allows_repeated_close() {
        let state = Mutex::new(Some(1));
        discard(&state);
        assert!(state.lock().unwrap().is_none());
        discard(&state);
    }
}
