// 初版: Antigravity / Claude Opus 5.5 (Medium) / 2026-10-31 (#29)
// 契約テスト（08 §2.3）の設定。build:wasm の生成物を Node で読み込む

import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      // vite.config.ts と同じ。型は src/tepst-wasm.d.ts
      'tepst-wasm': fileURLToPath(new URL('src/wasm/tepst_wasm.js', import.meta.url)),
    },
  },
  test: {
    // fsModuleCache の置き場所をパッケージごとに分ける（既定はワークスペースのルートで全パッケージが共有し、
    // pnpm -r test の並行実行で削除と書き込みが衝突する。#52・08 §4）
    fsModuleCachePath: 'node_modules/.vitest-cache',
    environment: 'node',
    include: ['src/**/*.contract.test.ts'],
    // WASM のコンパイルと同梱フォントの読み込みに数秒かかることがある
    testTimeout: 60_000,
  },
})
