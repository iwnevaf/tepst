// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#104)

//! デスクトップの `id` の生成器（`docs/05_document_model.md` §4.3）。
//!
//! 時刻は OS の時計、乱数は OS の乱数（`getrandom`）から得る。`id` の組み立てと印の計算は
//! `tepst-model` が行い、ここは時刻と乱数を渡すだけである。

use std::time::{SystemTime, UNIX_EPOCH};

use tepst_model::{IdSource, TepstError};

/// OS の時計と乱数を使う `id` の生成器。
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemIdSource;

impl IdSource for SystemIdSource {
    fn unix_millis(&mut self) -> u64 {
        // 時計が 1970 年より前を指していれば 0 にする。`id` の重複は乱数の領域で避ける
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| {
                u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
            })
    }

    fn fill_random(&mut self, bytes: &mut [u8]) -> Result<(), TepstError> {
        getrandom::fill(bytes).map_err(|error| TepstError::Internal {
            message: format!("乱数を得られませんでした: {error}"),
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use tepst_model::{BlockNode, DocumentFormat, generate_block_id};

    use super::*;

    #[test]
    fn generates_distinct_ids_with_the_current_time() {
        let before = SystemIdSource.unix_millis();
        let ids: HashSet<String> = (0..1000)
            .map(|_| generate_block_id(&mut SystemIdSource).unwrap())
            .collect();
        let after = SystemIdSource.unix_millis();
        assert_eq!(ids.len(), 1000);
        for id in &ids {
            // 先頭 48 ビットは作ったときの時刻（ミリ秒）
            let millis = u64::from_str_radix(&id[..8], 16).unwrap() << 16
                | u64::from_str_radix(&id[9..13], 16).unwrap();
            assert!((before..=after).contains(&millis), "{id}");
            assert_eq!(&id[14..15], "7", "{id}");
        }
    }

    // 作った `id` は、開くときの検査で印のある UUID として扱われる
    #[test]
    fn generated_ids_pass_the_check_on_open() {
        let fixture = include_str!("../../tepst-model/tests/fixtures/v1/paragraph.json");
        let id = generate_block_id(&mut SystemIdSource).unwrap();
        let text = fixture.replace("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d", &id);
        assert_ne!(text, fixture);
        let opened =
            tepst_model::open_document(&text, DocumentFormat::Package, &mut SystemIdSource)
                .unwrap();
        assert_eq!(opened.signs.reassigned_ids(), 0);
        // 振り直すときも、この生成器で作った印のある `id` になる
        let opened =
            tepst_model::open_document(fixture, DocumentFormat::Package, &mut SystemIdSource)
                .unwrap();
        assert_eq!(opened.signs.unmarked_ids, 1);
        let BlockNode::Paragraph(paragraph) = &opened.document.body[0] else {
            panic!("段落のはず");
        };
        let again = fixture.replace("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7d", &paragraph.id);
        let opened =
            tepst_model::open_document(&again, DocumentFormat::Package, &mut SystemIdSource)
                .unwrap();
        assert_eq!(opened.signs.reassigned_ids(), 0);
    }

    #[test]
    fn fills_random_bytes() {
        let mut first = [0; 32];
        let mut second = [0; 32];
        SystemIdSource.fill_random(&mut first).unwrap();
        SystemIdSource.fill_random(&mut second).unwrap();
        assert_ne!(first, second);
    }
}
