// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#111)
// テスト用の文書を作る（テストからだけ使う）

import type { TepstDocument } from '@tepst/platform'

/** 段落を `texts` の数だけ持つ文書。段落の `id` は並び順から決まるので、同じ引数なら同じ内容になる */
export const createTestDocument = (texts: readonly string[]): TepstDocument => ({
  schemaVersion: 1,
  meta: { title: '', author: '', lang: 'ja', createdAt: '2026-11-03T00:00:00Z', generator: 'tepst/test' },
  settings: {
    page: {
      paper: 'a4',
      orientation: 'portrait',
      margin: { top: '25mm', bottom: '25mm', left: '20mm', right: '20mm' },
      columns: 1,
    },
    text: { font: ['XITS', 'Noto Serif JP'], size: '10.5pt', lang: 'ja', leading: '1.0em', justify: true },
    heading: { numbering: '1.1' },
    math: { trailingPunctuation: [',', '.'] },
    template: 'default',
    plugins: [],
  },
  body: texts.map((text, index) => ({
    type: 'paragraph',
    id: `019a3000-0000-7000-8000-${String(index).padStart(12, '0')}`,
    children: text === '' ? [] : [{ type: 'text', text }],
  })),
})
