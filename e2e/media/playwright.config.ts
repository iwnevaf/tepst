// 初版: Claude Code / Sonnet 5.5 / 2026-12-11 (#567)
//
// 公開する見本の文書・画面の画像・デモを撮り直すための設定（`pnpm capture:media`）。E2E の検査ではないので、
// `pnpm test:e2e:electron` の設定には入れない。

import { defineConfig } from '@playwright/test'

// eslint-disable-next-line import-x/no-default-export -- Playwright は設定を既定の export から読む
export default defineConfig({
  testDir: '.',
  // Git に入れない e2e/test-results/ の下に出す
  outputDir: '../test-results/media',
  workers: 1,
  timeout: 300_000,
})
