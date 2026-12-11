// 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#119)

import { defineConfig } from '@playwright/test'

// eslint-disable-next-line import-x/no-default-export -- Playwright は設定を既定の export から読む
export default defineConfig({
  outputDir: 'test-results',
  projects: [{ name: 'electron', testDir: './electron' }],
  workers: 1,
})
