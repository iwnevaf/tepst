// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#104)
//
// ブロックの `id`（印のある UUID の版 7）を作る（05 §4.3）。
// Rust の `tepst-model` の `block_id.rs` と同じ計算である。ブロックは TS の側でも作るので、両者が同じ結果になることを
// `crates/tepst-model/tests/fixtures/block-id.json` を使う契約テスト（block-id.test.ts）で確かめる。
// 印の確かめ（ファイルを開くときの検査）は Rust の `open_document` だけが行い、ここには書かない（02 §8 の 2）。

/**
 * 印の計算に使う定数（生成に使う最新のもの）。Rust の `MARK_KEYS[0]` と同じ。
 * 定数を足すときは Rust と同時に替える
 */
const MARK_KEY = new TextEncoder().encode('tepst-block-id/1')

const FNV_OFFSET_BASIS = 0x81_1c_9d_c5
const FNV_PRIME = 0x01_00_01_93

/** 時刻の欄（48 ビット）に入る値の個数。これを超える時刻は下位 48 ビットだけを使う（Rust と同じ） */
const TIMESTAMP_RANGE = 2 ** 48

/** 新しい `id` に要る乱数のバイト数。このうち 42 ビットを使う */
const BLOCK_ID_RANDOM_BYTES = 6

/** `key` に UUID の先頭 12 バイトを続けたものの FNV-1a（32 ビット） */
const mark = (key: Uint8Array, bytes: Uint8Array): number => {
  let hash = FNV_OFFSET_BASIS
  for (const byte of [...key, ...bytes.subarray(0, 12)]) {
    hash = Math.imul(hash ^ byte, FNV_PRIME) >>> 0
  }
  return hash
}

const toHex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

/**
 * 時刻（UNIX 時刻のミリ秒）と 6 バイトの乱数から、印のある `id` を作る。
 * Rust の `block_id_from_parts` と同じ計算で、契約テストの入力にもなる。
 * 契約は `unixMillis` が 2^53 未満の整数であることだけで、それ以外の値（負数・小数・非有限数など）の結果は保証しない
 */
export const blockIdFromParts = (unixMillis: number, random: Uint8Array): string => {
  if (random.length !== BLOCK_ID_RANDOM_BYTES) {
    throw new RangeError(`乱数は ${String(BLOCK_ID_RANDOM_BYTES)} バイトでなければなりません`)
  }
  // 2^53 未満の整数なら、割り算で 1 バイトずつ取り出しても誤差は出ない
  let millis = Math.max(0, Math.floor(unixMillis)) % TIMESTAMP_RANGE
  const bytes = new Uint8Array(16)
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = millis % 256
    millis = Math.floor(millis / 256)
  }
  const [r0 = 0, r1 = 0, r2 = 0, r3 = 0, r4 = 0, r5 = 0] = random
  // 版（7）と、乱数の上位 4 ビット
  bytes[6] = 0x70 | (r0 & 0x0f)
  bytes[7] = r1
  // 変種（10）と、乱数の 6 ビット（RFC 9562）
  bytes[8] = 0x80 | (r2 & 0x3f)
  bytes[9] = r3
  bytes[10] = r4
  bytes[11] = r5
  new DataView(bytes.buffer).setUint32(12, mark(MARK_KEY, bytes))
  const hex = toHex(bytes)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * 印のある新しい `id` を作る。時刻は `Date.now()`、乱数は `crypto.getRandomValues()` から得る
 * （`crypto.randomUUID` と違い、安全なコンテキストでなくても使える）
 */
export const createBlockId = (): string =>
  blockIdFromParts(Date.now(), crypto.getRandomValues(new Uint8Array(BLOCK_ID_RANDOM_BYTES)))
