// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)
// @tepst/app のテストの設定。画面の .vue と @tepst/ui の部品を読むので、packages/ui と同じ構成にする

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [vue()],
  test: {
    // fsModuleCache の置き場所をパッケージごとに分ける（既定はワークスペースのルートで全パッケージが共有し、
    // pnpm -r test の並行実行で削除と書き込みが衝突する。#52・08 §4）
    fsModuleCachePath: 'node_modules/.vitest-cache',
    environment: 'happy-dom',
    server: {
      deps: {
        // Vuetify は部品ごとに .css を import するので、Node にそのまま読ませず Vite で変換する
        inline: ['vuetify'],
      },
    },
  },
})
