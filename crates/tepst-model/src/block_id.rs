// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#104)

//! ブロックの `id` の生成と、印の確かめ（`docs/05_document_model.md` §4.3）。
//!
//! `id` は UUID の版 7 で、乱数の領域の末尾 32 ビット（バイト 12〜15）に印を入れる。印は、定数のバイト列に
//! UUID の先頭 12 バイトを続けたものの FNV-1a（32 ビット）で、ビッグエンディアンで書き込む。
//! 表記は小文字・ハイフン付きの 36 文字である。
//!
//! 時刻と乱数は `tepst-model` から直接読めない（02 §8 の 1）ので、[`IdSource`] で注入する。
//! 実装は `tepst-native`（デスクトップ）と `tepst-wasm`（Web）に置く。
//! TS 側にも同じ計算がある（`packages/editor-core` の `block-id.ts`）。両者が同じ結果になることは、
//! `tests/fixtures/block-id.json` を使う契約テストで確かめる。

use crate::error::TepstError;

/// 印の計算に使う定数。生成には先頭の定数を使い、確かめではすべてを有効として扱う（05 §4.3）。
///
/// 定数は公開される前提で、改ざんの防止には使わない。定数を足すときは先頭に足し、古いものは消さない
/// （古いファイルに警告を出さないため）。TS 側（`block-id.ts`）の定数も同時に替える。
const MARK_KEYS: [&[u8]; 1] = [b"tepst-block-id/1"];

/// FNV-1a（32 ビット）の初期値。
const FNV_OFFSET_BASIS: u32 = 0x811c_9dc5;

/// FNV-1a（32 ビット）の乗数。
const FNV_PRIME: u32 = 0x0100_0193;

/// UUID の版 7 の時刻の欄（48 ビット）に入る値の範囲。これを超える時刻は下位 48 ビットだけを使う。
const TIMESTAMP_MASK: u64 = (1 << 48) - 1;

/// 新しい `id` に要る乱数のバイト数。このうち 42 ビットを使う（版と変種のビットを除いた残り）。
pub(crate) const RANDOM_BYTES: usize = 6;

/// `id` の生成器に時刻と乱数を渡すトレイト（05 §4.3）。
///
/// `tepst-model` は時刻と乱数を直接使えない（02 §8 の 1）ので、呼び出し側が実装を渡す。
/// 実装は `tepst-native` の `SystemIdSource` と `tepst-wasm` の `WebIdSource` にある。
pub trait IdSource {
    /// 現在の UNIX 時刻（ミリ秒）。
    fn unix_millis(&mut self) -> u64;

    /// `bytes` を一様な乱数で埋める。
    ///
    /// カウンタや時刻から作った値を使わない（`uuid` crate の `now_v7()` のような作り方では、
    /// 1 ミリ秒の間に作った `id` の乱数の領域が連続し、05 §4.3 の重複の確率の見積もりが成り立たない）。
    ///
    /// # Errors
    ///
    /// 乱数を得られなかったときは [`TepstError::Internal`] を返す。
    fn fill_random(&mut self, bytes: &mut [u8]) -> Result<(), TepstError>;
}

/// 印のある新しい `id`（UUID の版 7）を作る。
///
/// # Errors
///
/// `source` が乱数を得られなかったときは、そのエラーを返す。
pub fn generate_block_id(source: &mut dyn IdSource) -> Result<String, TepstError> {
    let mut random = [0; RANDOM_BYTES];
    source.fill_random(&mut random)?;
    Ok(block_id_from_parts(source.unix_millis(), random))
}

/// 時刻と乱数から、印のある `id` を作る。
///
/// TS 側の `blockIdFromParts` と同じ計算で、契約テストの入力にもなる。
pub(crate) fn block_id_from_parts(unix_millis: u64, random: [u8; RANDOM_BYTES]) -> String {
    let millis = (unix_millis & TIMESTAMP_MASK).to_be_bytes();
    let [_, _, t0, t1, t2, t3, t4, t5] = millis;
    let [r0, r1, r2, r3, r4, r5] = random;
    let mut bytes = [
        t0,
        t1,
        t2,
        t3,
        t4,
        t5,
        // 版（7）と、乱数の上位 4 ビット
        0x70 | (r0 & 0x0f),
        r1,
        // 変種（10）と、乱数の 6 ビット（RFC 9562）
        0x80 | (r2 & 0x3f),
        r3,
        r4,
        r5,
        0,
        0,
        0,
        0,
    ];
    let mark = mark(MARK_KEYS[0], &bytes);
    bytes[12..].copy_from_slice(&mark.to_be_bytes());
    format_uuid(&bytes)
}

/// 印のある `id` かどうか。表記が小文字・ハイフン付きの 36 文字でなければ、印も確かめない。
pub(crate) fn is_marked(id: &str) -> bool {
    parse_uuid(id).is_some_and(|bytes| has_mark(&bytes))
}

/// 小文字・ハイフン付きの 36 文字の UUID の表記を読む。それ以外の表記（大文字・波括弧など）は `None`。
///
/// 05 §4.3 で `id` の表記を 1 つに決めているので、同じ UUID でも別の表記は「UUID の形式でない」とみなす。
pub(crate) fn parse_uuid(id: &str) -> Option<[u8; 16]> {
    let text = id.as_bytes();
    if text.len() != 36 {
        return None;
    }
    let mut bytes = [0; 16];
    let mut digits = text
        .iter()
        .enumerate()
        .filter(|&(index, _)| !matches!(index, 8 | 13 | 18 | 23));
    for byte in &mut bytes {
        let (_, &high) = digits.next()?;
        let (_, &low) = digits.next()?;
        *byte = (hex_digit(high)? << 4) | hex_digit(low)?;
    }
    [8, 13, 18, 23]
        .iter()
        .all(|&index| text[index] == b'-')
        .then_some(bytes)
}

fn hex_digit(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        _ => None,
    }
}

fn has_mark(bytes: &[u8; 16]) -> bool {
    let written = u32::from_be_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
    MARK_KEYS.iter().any(|key| mark(key, bytes) == written)
}

/// `key` に UUID の先頭 12 バイトを続けたものの FNV-1a（32 ビット）。
fn mark(key: &[u8], bytes: &[u8; 16]) -> u32 {
    key.iter()
        .chain(&bytes[..12])
        .fold(FNV_OFFSET_BASIS, |hash, &byte| {
            (hash ^ u32::from(byte)).wrapping_mul(FNV_PRIME)
        })
}

fn format_uuid(bytes: &[u8; 16]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(36);
    for (index, byte) in bytes.iter().enumerate() {
        if matches!(index, 4 | 6 | 8 | 10) {
            out.push('-');
        }
        out.push(char::from(HEX[usize::from(byte >> 4)]));
        out.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    out
}

/// テスト用の決まった値を返す生成器。`tepst-model` の中のテストで使う。
#[cfg(test)]
pub(crate) mod testing {
    use super::IdSource;
    use crate::error::TepstError;

    /// 呼ぶたびに乱数の値を 1 ずつ増やす生成器。`repeat` が `Some(n)` なら、n 回ごとに同じ値に戻る。
    pub(crate) struct CountingSource {
        pub(crate) next: u64,
        pub(crate) repeat: Option<u64>,
        pub(crate) calls: u64,
    }

    impl CountingSource {
        pub(crate) fn new() -> Self {
            Self {
                next: 0,
                repeat: None,
                calls: 0,
            }
        }
    }

    impl IdSource for CountingSource {
        fn unix_millis(&mut self) -> u64 {
            1_762_387_200_000
        }

        fn fill_random(&mut self, bytes: &mut [u8]) -> Result<(), TepstError> {
            self.calls += 1;
            let value = self.next;
            self.next += 1;
            if let Some(n) = self.repeat {
                self.next %= n;
            }
            let be = value.to_be_bytes();
            bytes.fill(0);
            for (dst, src) in bytes.iter_mut().rev().zip(be.into_iter().rev()) {
                *dst = src;
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fmt::Write as _;

    use serde::{Deserialize, Serialize};

    use super::testing::CountingSource;
    use super::*;

    /// 契約テストの 1 件（`tests/fixtures/block-id.json`）。TS の `block-id.test.ts` も同じファイルを読む。
    #[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Vector {
        /// UNIX 時刻（ミリ秒）。
        unix_millis: u64,
        /// 乱数の 6 バイト（16 進）。
        random: String,
        /// 作られる `id`。
        id: String,
    }

    const VECTORS_PATH: &str = "tests/fixtures/block-id.json";
    const VECTORS: &str = include_str!("../tests/fixtures/block-id.json");

    /// 契約テストの入力。時刻の端（0・48 ビットの最大・48 ビットを超える値）と、乱数の端
    /// （全部 0・全部 1・版と変種のビットに重なる値）を含める。
    fn vector_inputs() -> Vec<(u64, [u8; RANDOM_BYTES])> {
        vec![
            (0, [0; 6]),
            (0, [0xff; 6]),
            (1, [0x01, 0x02, 0x03, 0x04, 0x05, 0x06]),
            (1_730_253_600_000, [0x7d, 0x4e, 0x8b, 0x1c, 0x2d, 0x3e]),
            (1_762_387_200_000, [0xf0, 0x0f, 0xc0, 0x3f, 0x80, 0x7f]),
            (1_762_387_200_001, [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]),
            (TIMESTAMP_MASK, [0xa5; 6]),
            (TIMESTAMP_MASK + 6, [0x5a; 6]),
        ]
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().fold(String::new(), |mut out, byte| {
            write!(out, "{byte:02x}").unwrap();
            out
        })
    }

    fn expected_vectors() -> Vec<Vector> {
        vector_inputs()
            .into_iter()
            .map(|(unix_millis, random)| Vector {
                unix_millis,
                random: hex(&random),
                id: block_id_from_parts(unix_millis, random),
            })
            .collect()
    }

    // 契約: fixture の `id` は Rust の計算と一致する（TS の block-id.test.ts が同じファイルで TS の計算を確かめる）
    #[test]
    fn vectors_match_the_fixture() {
        let vectors: Vec<Vector> = serde_json::from_str(VECTORS).unwrap();
        assert_eq!(vectors, expected_vectors());
        for vector in &vectors {
            assert!(is_marked(&vector.id), "{}", vector.id);
        }
    }

    /// fixture を書き直す。計算や入力を変えたときだけ実行し、変えた理由を PR に書く。
    #[test]
    #[ignore = "fixture を書き換えるので、計算を変えたときだけ明示的に実行する"]
    fn update_vectors() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(VECTORS_PATH);
        let mut text = serde_json::to_string_pretty(&expected_vectors()).unwrap();
        text.push('\n');
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn generated_ids_are_marked_uuid_v7() {
        let mut source = CountingSource::new();
        let first = generate_block_id(&mut source).unwrap();
        let second = generate_block_id(&mut source).unwrap();
        assert_ne!(first, second);
        for id in [&first, &second] {
            assert!(is_marked(id), "{id}");
            let bytes = parse_uuid(id).unwrap();
            assert_eq!(bytes[6] >> 4, 7, "版は 7: {id}");
            assert_eq!(bytes[8] >> 6, 0b10, "変種は 10: {id}");
            assert_eq!(id.len(), 36);
            assert_eq!(id.to_lowercase(), *id);
        }
        // 時刻はビッグエンディアンで先頭 48 ビットに入る（1762387200000 = 0x019a_5676_8800）
        assert!(first.starts_with("019a5676-8800-7"), "{first}");
    }

    // 印の計算は FNV-1a（32 ビット）である。既知の値で確かめる（空の入力は初期値、"a" は 0xe40c292c）
    #[test]
    fn mark_is_fnv1a_32() {
        let fnv = |input: &[u8]| {
            input.iter().fold(FNV_OFFSET_BASIS, |hash, &byte| {
                (hash ^ u32::from(byte)).wrapping_mul(FNV_PRIME)
            })
        };
        assert_eq!(fnv(b""), 0x811c_9dc5);
        assert_eq!(fnv(b"a"), 0xe40c_292c);
        assert_eq!(fnv(b"foobar"), 0xbf9c_f968);
        let bytes = [0x11; 16];
        let mut input = MARK_KEYS[0].to_vec();
        input.extend_from_slice(&bytes[..12]);
        assert_eq!(mark(MARK_KEYS[0], &bytes), fnv(&input));
    }

    #[test]
    fn rejects_ids_without_mark_or_in_another_notation() {
        let id = block_id_from_parts(1_762_387_200_000, [1, 2, 3, 4, 5, 6]);
        assert!(is_marked(&id));
        // 印の 1 ビットでも違えば無効
        let mut broken = id.clone();
        let last = if broken.ends_with('0') { "1" } else { "0" };
        broken.replace_range(35.., last);
        assert!(!is_marked(&broken), "{broken}");
        // 先頭 12 バイトが変われば印も合わない
        let mut shifted = id.clone();
        shifted.replace_range(0..1, if id.starts_with('0') { "1" } else { "0" });
        assert!(!is_marked(&shifted));
        // 別の表記は UUID の形式とみなさない
        for other in [
            id.to_uppercase(),
            format!("{{{id}}}"),
            id.replace('-', ""),
            format!("{id} "),
            id[..35].to_owned(),
            String::new(),
            "019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7c".to_owned(),
        ] {
            assert!(!is_marked(&other), "{other}");
        }
        assert!(parse_uuid(&id.to_uppercase()).is_none());
        assert!(parse_uuid("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7c").is_some());
        assert!(parse_uuid("019a3b2c-7d4e-7a10-8b1c+2d3e4f5a6b7c").is_none());
        assert!(parse_uuid("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6b7g").is_none());
        // 36 バイトでも ASCII でない文字を含むものは読まない
        assert!(parse_uuid("019a3b2c-7d4e-7a10-8b1c-2d3e4f5a6あ").is_none());
    }

    #[test]
    fn errors_from_the_source_are_returned() {
        struct Failing;
        impl IdSource for Failing {
            fn unix_millis(&mut self) -> u64 {
                0
            }
            fn fill_random(&mut self, _: &mut [u8]) -> Result<(), TepstError> {
                Err(TepstError::Internal {
                    message: "乱数を得られません".into(),
                })
            }
        }
        assert!(matches!(
            generate_block_id(&mut Failing),
            Err(TepstError::Internal { .. })
        ));
    }
}
