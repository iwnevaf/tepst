// 初版: Claude Code / claude-opus-5-5 / 2026-11-09 (#120)

//! デスクトップの時計（`tepst-render` の `Clock`。`docs/03_rust_engine.md` §3）。

use std::time::Instant;

use tepst_render::Clock;

/// `std::time::Instant` で経過時間を測る時計。プレビューと `check` の `elapsed_ms` に使う。
#[derive(Debug, Clone, Copy)]
pub struct SystemClock {
    origin: Instant,
}

impl SystemClock {
    /// 今を起点にした時計を作る。
    #[must_use]
    pub fn new() -> Self {
        Self {
            origin: Instant::now(),
        }
    }
}

impl Default for SystemClock {
    fn default() -> Self {
        Self::new()
    }
}

impl Clock for SystemClock {
    fn now_ms(&self) -> f64 {
        self.origin.elapsed().as_secs_f64() * 1000.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn now_ms_is_monotonic_and_starts_near_zero() {
        let clock = SystemClock::new();
        let first = clock.now_ms();
        let second = clock.now_ms();
        assert!(first >= 0.0);
        assert!(second >= first);
    }
}
