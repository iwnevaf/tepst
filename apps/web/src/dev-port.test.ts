// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#26)

import { describe, expect, it } from 'vitest'

// eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
import { devPort } from '../../../scripts/dev-port'

describe('devPort', () => {
  it('未設定・空なら既定のポートを使う', () => {
    expect(devPort(5173, '')).toBe(5173)
  })

  it('環境変数のポートを使う', () => {
    expect(devPort(5173, '5180')).toBe(5180)
  })

  it.each(['abc', '0', '70000', '51.5'])('ポートとして読めない値 %s は失敗する', (value) => {
    expect(() => devPort(5173, value)).toThrow('TEPST_DEV_PORT')
  })
})
