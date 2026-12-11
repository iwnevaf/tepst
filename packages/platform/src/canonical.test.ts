// 初版: Claude Code / claude-sonnet-5-5 / 2026-11-05 (#103)
/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

// document.json の正規形の契約テスト（05 §4.2・08 §2.2）。
// 正規形は `JSON.stringify(doc, null, 2) + "\n"` と同じ文字列である。Rust の書き出し
// （crates/tepst-model の canonical.rs）は、同じファイルを読み込んで書き出した結果がファイルと一致することを確かめる。
// ここでは、そのファイルが JSON.stringify の出力そのものであることを確かめる。2 つのテストで、
// Rust の出力と JSON.stringify の出力が一致することになる。
// 書き出す前の入力（正規化で中身が変わるもの、tests/fixtures/v1/normalize.json を含む）は v1/ にあり、
// JSON.stringify の出力と一致しないので、ここでは扱わない。canonical/ には正規形のファイルだけを置く。
const dir = fileURLToPath(new URL('../../../crates/tepst-model/tests/fixtures/canonical/', import.meta.url))
const files = readdirSync(dir).filter((name) => name.endsWith('.json'))

describe('document.json の正規形の fixtures', () => {
  it('fixtures がある', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  it.each(files)('%s は JSON.stringify(doc, null, 2) + "\\n" と一致する', (name) => {
    const text = readFileSync(`${dir}${name}`, 'utf8')
    expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`)
  })
})
