// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#17)
import { describe, expect, it } from 'vitest'

import * as entry from './index'

describe('@tepst/app-core', () => {
  it('入口から AppApi を作る関数と Action の一覧を公開している', () => {
    expect(entry.createAppApi).toBeTypeOf('function')
    expect(entry.ACTION_IDS).toContain('file.exportPdf')
  })
})
