// 初版: Claude Code / claude-opus-5-5 / 2026-11-10 (#126)

//! `MathEngine` の `comemo::evict` の頻度を決めるための計測（03 §3.6）。通常のテストでは実行しない。
//!
//! ```text
//! cargo test --release -p tepst-render --test math_evict -- --ignored --nocapture
//! ```
//!
//! 数える割り当て器で、生きているヒープの大きさを測る。結果は 03 §3.6 に書いた。

#![expect(
    clippy::print_stdout,
    unsafe_code,
    clippy::unwrap_used,
    reason = "計測の結果を表示する。ヒープの大きさを測るため、割り当て器を包む。計測の補助の関数は失敗したら止めてよい"
)]

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use tepst_model::{MathMode, MathRenderRequest, MathStyle, MathSyntax, PreviewOptions};
use tepst_render::{
    DEFAULT_EVICT_MAX_AGE, MathEngine, MemoryAssetProvider, MemoryPackageProvider, Session,
    StaticFontProvider,
};
use typst::foundations::Bytes;

/// 生きているヒープのバイト数を数える割り当て器。
struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);

// SAFETY: 割り当てと解放は System にそのまま任せ、バイト数を数えるだけ
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        LIVE.fetch_add(layout.size(), Ordering::Relaxed);
        // SAFETY: 呼び出し側の約束をそのまま System に渡す
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        // SAFETY: 同上
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn live_mib() -> f64 {
    #[expect(clippy::cast_precision_loss, reason = "表示用")]
    let bytes = LIVE.load(Ordering::Relaxed) as f64;
    bytes / 1024.0 / 1024.0
}

fn fonts() -> Arc<StaticFontProvider> {
    Arc::new(StaticFontProvider::new(
        typst_assets::fonts().map(Bytes::new),
    ))
}

fn request(index: usize) -> MathRenderRequest {
    MathRenderRequest {
        src: format!("sum_(k=1)^({index}) (x_k^2 + {index}) / sqrt(k + {index})"),
        syntax: MathSyntax::Typst,
        mode: MathMode::Inline,
        style: MathStyle {
            font: vec!["Libertinus Serif".into()],
            size: "10.5pt".into(),
            lang: "en".into(),
            leading: "1.0em".into(),
        },
    }
}

/// 欧文 70 段落（03 §6.1 と同じく、既定のページ設定で約 10 ページ）の文書。
fn document(marker: usize) -> tepst_model::Document {
    let paragraphs: Vec<String> = (0..70)
        .map(|index| {
            // 1 文字の変更を模すため、番号は最初の段落にだけ入れる
            let marker = if index == 0 { marker } else { 0 };
            format!(
                r#"{{"type":"paragraph","id":"019a3b2c-7d4e-7a10-8b1c-{index:012x}","children":[{{"type":"text","text":"{marker} Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure dolor in reprehenderit in voluptate velit esse."}}]}}"#
            )
        })
        .collect();
    let json = format!(
        r#"{{"schemaVersion":1,"meta":{{"title":"","author":"","lang":"en","createdAt":"2026-11-10T00:00:00Z","generator":"tepst/1.0.0"}},"settings":{{"page":{{"paper":"a4","orientation":"portrait","margin":{{"top":"25mm","bottom":"25mm","left":"20mm","right":"20mm"}},"columns":1}},"text":{{"font":["Libertinus Serif"],"size":"10.5pt","lang":"en","leading":"1.0em","justify":true}},"heading":{{"numbering":"1.1"}},"template":"default","plugins":[]}},"body":[{}]}}"#,
        paragraphs.join(",")
    );
    tepst_model::load(&json).unwrap()
}

fn preview_ms(session: &mut Session, marker: usize) -> f64 {
    let start = Instant::now();
    session
        .preview(
            &document(marker),
            &PreviewOptions {
                generation: 0,
                is_full_refresh: false,
            },
        )
        .unwrap();
    start.elapsed().as_secs_f64() * 1000.0
}

fn render_ms(engine: &mut MathEngine, request: &MathRenderRequest) -> f64 {
    let start = Instant::now();
    engine.render(request).unwrap();
    start.elapsed().as_secs_f64() * 1000.0
}

fn render_all(engine: &mut MathEngine, range: std::ops::Range<usize>, evict_each: bool) {
    for index in range {
        engine.render(&request(index)).unwrap();
        if evict_each {
            typst::comemo::evict(DEFAULT_EVICT_MAX_AGE);
        }
    }
}

#[test]
#[ignore = "計測。手で --release を付けて実行する"]
fn measure_math_engine_evict() {
    let fonts = fonts();
    let mut engine = MathEngine::new(fonts.clone());

    // 1. 式 1 つの時間: 初回・同じ式の 2 回目・別の式・キャッシュを全部捨てた後
    let first = render_ms(&mut engine, &request(0));
    let again = render_ms(&mut engine, &request(0));
    let other = render_ms(&mut engine, &request(1));
    typst::comemo::evict(0);
    let after_clear = render_ms(&mut engine, &request(0));
    println!(
        "式 1 つ: 初回 {first:.1} ms / 同じ式 {again:.2} ms / 別の式 {other:.2} ms / evict(0) の後 {after_clear:.2} ms"
    );
    let mut times: Vec<f64> = (10..1010)
        .map(|index| render_ms(&mut engine, &request(index)))
        .collect();
    times.sort_by(f64::total_cmp);
    println!("別の式 1000 個の中央値 {:.2} ms", times[times.len() / 2]);

    // 2. ヒープ: プレビューを温めた後 → 式 1000 個（evict なし）→ プレビューを DEFAULT_EVICT_MAX_AGE + 1 回
    typst::comemo::evict(0);
    let mut session = Session::new(
        fonts.clone(),
        Arc::new(MemoryAssetProvider::new()),
        Arc::new(MemoryPackageProvider::new()),
    );
    let mut marker = 1;
    for _ in 0..=DEFAULT_EVICT_MAX_AGE {
        preview_ms(&mut session, marker);
        marker += 1;
    }
    let warm = live_mib();
    render_all(&mut engine, 2000..3000, false);
    let after_math = live_mib();
    for _ in 0..=DEFAULT_EVICT_MAX_AGE {
        preview_ms(&mut session, marker);
        marker += 1;
    }
    let after_previews = live_mib();
    println!(
        "ヒープ: プレビューを温めた後 {warm:.1} MiB、式 1000 個の後 {after_math:.1} MiB、続けてプレビュー {} 回の後 {after_previews:.1} MiB",
        DEFAULT_EVICT_MAX_AGE + 1
    );

    // 3. プレビュー（1 文字の変更）の時間: 温まった状態・式 100 個（evict なし）の後・式 100 個（式ごとに evict）の後
    let mut warm_times = Vec::new();
    for _ in 0..5 {
        warm_times.push(preview_ms(&mut session, marker));
        marker += 1;
    }
    warm_times.sort_by(f64::total_cmp);
    render_all(&mut engine, 4000..4100, false);
    let after_plain = preview_ms(&mut session, marker);
    marker += 1;
    render_all(&mut engine, 5000..5100, true);
    let after_evict = preview_ms(&mut session, marker);
    println!(
        "プレビュー（1 文字の変更）: 温まった状態の中央値 {:.1} ms、式 100 個（evict なし）の後 {after_plain:.1} ms、式 100 個（式ごとに evict({DEFAULT_EVICT_MAX_AGE})）の後 {after_evict:.1} ms",
        warm_times[2]
    );
}
