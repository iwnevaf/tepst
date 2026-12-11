// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#104)
/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { blockIdFromParts, createBlockId } from './block-id'

// `id` の印の計算の契約テスト（05 §4.3・08 §2.2）。
// Rust（crates/tepst-model の block_id.rs）は、このファイルの `id` が Rust の計算と一致することを確かめる。
// ここでは同じファイルで TS の計算を確かめる。2 つのテストで、Rust と TS の結果が一致することになる。
const path = fileURLToPath(new URL('../../../crates/tepst-model/tests/fixtures/block-id.json', import.meta.url))

interface Vector {
  readonly unixMillis: number
  readonly random: string
  readonly id: string
}

const isVector = (value: unknown): value is Vector =>
  typeof value === 'object' &&
  value !== null &&
  'unixMillis' in value &&
  typeof value.unixMillis === 'number' &&
  'random' in value &&
  typeof value.random === 'string' &&
  'id' in value &&
  typeof value.id === 'string'

const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
const vectors = Array.isArray(parsed) ? parsed.filter(isVector) : []

const fromHex = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16))

describe('ブロックの id の印', () => {
  it('fixture が読める', () => {
    expect(Array.isArray(parsed)).toBe(true)
    expect(vectors.length).toBeGreaterThan(0)
    expect(vectors).toHaveLength(Array.isArray(parsed) ? parsed.length : -1)
  })

  it.each(vectors)('$unixMillis・$random から Rust と同じ $id を作る', ({ unixMillis, random, id }) => {
    expect(blockIdFromParts(unixMillis, fromHex(random))).toBe(id)
  })

  it('乱数のバイト数が違えば作らない', () => {
    expect(() => blockIdFromParts(0, new Uint8Array(5))).toThrow(RangeError)
    expect(() => blockIdFromParts(0, new Uint8Array(7))).toThrow(RangeError)
  })

  it('createBlockId は今の時刻を持つ、小文字・ハイフン付きの UUID の版 7 を作る', () => {
    const before = Date.now()
    const ids = Array.from({ length: 1000 }, () => createBlockId())
    const after = Date.now()
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) {
      expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u)
      const millis = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16)
      expect(millis).toBeGreaterThanOrEqual(before)
      expect(millis).toBeLessThanOrEqual(after)
    }
  })
})
