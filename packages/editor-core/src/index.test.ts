// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#17)
import { describe, expect, it } from 'vitest'

import * as entry from './index'
import { createTestDocument } from './test-document'

describe('@tepst/editor-core', () => {
  it('入口から DocStore とエディタを作る関数を公開している', () => {
    expect(entry.createDocStore).toBeTypeOf('function')
    expect(entry.mountStructuredEditor).toBeTypeOf('function')
    expect(entry.createBlockId).toBeTypeOf('function')
  })

  it('入口から既知のノードに絞る型ガードを公開している', () => {
    expect(entry.isInline({ type: 'text', text: 'a' }, 'text')).toBe(true)
    expect(entry.isBlock({ type: 'paragraph', id: 'p', children: [] }, 'paragraph')).toBe(true)
  })

  it('入口から文書の設定を数式の見た目にする関数を公開している（本文と app-core の組版で共有する）', () => {
    const document = createTestDocument([])
    const { font, size, lang, leading } = document.settings.text

    expect(entry.toMathStyle(document)).toEqual({ font, size, lang, leading })
  })
})
