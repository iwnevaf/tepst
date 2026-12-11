// 初版: Claude Code / Opus 5.5 / 2026-11-17 (#118)
// テスト用の文書（テストからだけ使う）。開くファイルの中身などに使う

import { createDefaultDocument } from '@tepst/platform'

import type { TepstDocument } from '@tepst/platform'

/** 段落 1 つの文書。設定は Rust の既定値で、作成時刻と `id` は定数にして、同じ内容になるようにする */
export const SAMPLE_DOCUMENT: TepstDocument = {
  ...createDefaultDocument('2026-10-30T02:00:00Z', 'tepst/test'),
  body: [
    {
      type: 'paragraph',
      id: '019a3000-0000-7000-8000-000000000001',
      children: [{ type: 'text', text: 'こんにちは、Tepst。' }],
    },
  ],
}
