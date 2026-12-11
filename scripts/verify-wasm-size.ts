// 初版: Codex / GPT-6.2 Sol / 2026-12-02 (#123)

import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const targetBytes = 10_000_000
const wasm = readFileSync(new URL('../apps/web/src/wasm/tepst_wasm_bg.wasm', import.meta.url))
const gzipBytes = gzipSync(wasm, { level: 9 }).byteLength

console.log(`WASM: ${String(wasm.byteLength)} バイト、gzip -9: ${String(gzipBytes)} バイト`)
if (gzipBytes > targetBytes) {
  console.warn(`WASM の gzip -9 のサイズが目標の ${String(targetBytes)} バイトを超えています`)
}
