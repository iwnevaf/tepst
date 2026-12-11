// 初版: Claude Code / Opus 5.5 / 2026-12-04 (#493)
import { describe, expect, it } from 'vitest'

import { FIGURE, FIGURE_CAPTION } from './figure-names'
import { createTepstExtensions } from './tiptap-adapter'

describe('図のノードの名前', () => {
  it('スキーマの図とキャプションのノードの名前と一致する（クリップボードの図の記録・別の文書の判定が使う）', () => {
    const names = createTepstExtensions(() => 'id').map((extension) => extension.name)
    expect(names).toContain(FIGURE)
    expect(names).toContain(FIGURE_CAPTION)
    expect(FIGURE).toBe('figure')
  })
})
