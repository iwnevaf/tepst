// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24)
// @tepst/ui のテストの設定。SFC（.vue）を読むために @vitejs/plugin-vue を使う

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [vue()],
  test: {
    // fsModuleCache の置き場所をパッケージごとに分ける（既定はワークスペースのルートで全パッケージが共有し、
    // pnpm -r test の並行実行で削除と書き込みが衝突する。#52・08 §4）
    fsModuleCachePath: 'node_modules/.vitest-cache',
    // 部品のテストに DOM が要る。jsdom より起動が速く、依存も少ない happy-dom にした
    environment: 'happy-dom',
    server: {
      deps: {
        // Vuetify は部品ごとに .css を import するので、Node にそのまま読ませず Vite で変換する
        inline: ['vuetify'],
      },
    },
  },
})
