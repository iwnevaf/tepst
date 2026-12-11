// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)

import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // fsModuleCache の置き場所をパッケージごとに分ける（既定はワークスペースのルートで全パッケージが共有し、
    // pnpm -r test の並行実行で削除と書き込みが衝突する。#52・08 §4）
    fsModuleCachePath: 'node_modules/.vitest-cache',
    environment: 'node',
    // 契約テストは build:napi の生成物が要るので、pnpm test:contract（vitest.contract.config.ts）で実行する
    exclude: [...configDefaults.exclude, '**/*.contract.test.ts'],
  },
})
