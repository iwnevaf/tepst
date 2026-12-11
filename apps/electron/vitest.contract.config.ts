// 初版: Antigravity / Claude Opus 5.5 (Medium) / 2026-10-31 (#29)
// 契約テスト（08 §2.3）の設定。build:napi の生成物（native/tepst_napi.node）を Node で読み込む

import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // fsModuleCache の置き場所をパッケージごとに分ける（既定はワークスペースのルートで全パッケージが共有し、
    // pnpm -r test の並行実行で削除と書き込みが衝突する。#52・08 §4）
    fsModuleCachePath: 'node_modules/.vitest-cache',
    environment: 'node',
    include: ['src/**/*.contract.test.ts'],
    // 既定のフォント入りのコンパイルは CI のランナーで数秒かかることがある
    testTimeout: 60_000,
  },
})
