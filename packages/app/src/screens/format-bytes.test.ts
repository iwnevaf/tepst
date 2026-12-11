// 初版: Claude Code / Opus 5.5 / 2026-12-04 (#503)

import { describe, expect, it } from 'vitest'

import { formatBytes } from './format-bytes'

const t = (key: string, values: Record<string, unknown>): string => `${String(values.value)} ${key}`

describe('formatBytes', () => {
  it('1 KiB 未満はバイト、1 MiB 未満は KiB、それ以上は MiB で、小数第 1 位まで出す', () => {
    expect(formatBytes(0, t)).toBe('0 unit.bytes')
    expect(formatBytes(1023, t)).toBe('1023 unit.bytes')
    expect(formatBytes(1024, t)).toBe('1 unit.kibibytes')
    expect(formatBytes(1536, t)).toBe('1.5 unit.kibibytes')
    expect(formatBytes(5 * 1024 * 1024 + 300 * 1024, t)).toBe('5.3 unit.mebibytes')
  })

  it('単位は丸めた後の値で選び、MiB の境目のすぐ下を 1024 KiB にしない', () => {
    expect(formatBytes(1024 * 1024 - 1, t)).toBe('1 unit.mebibytes')
    expect(formatBytes(Math.floor(1023.95 * 1024), t)).toBe('1023.9 unit.kibibytes')
    expect(formatBytes(Math.ceil(1023.95 * 1024), t)).toBe('1 unit.mebibytes')
  })
})
