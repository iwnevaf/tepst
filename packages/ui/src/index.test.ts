// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#17)
import { describe, expect, it } from 'vitest'

import * as entry from './index'

describe('@tepst/ui', () => {
  it('入口のモジュールを読み込める', () => {
    expect(entry).toBeTypeOf('object')
  })
})
