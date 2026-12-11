// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#17)
import { describe, expect, it } from 'vitest'

import * as entry from './index'

describe('@tepst/app', () => {
  it('入口から起動の関数を公開している', () => {
    expect(entry.bootstrap).toBeTypeOf('function')
  })
})
