// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)
// Electron 版のビルド設定。開発サーバーのポートは環境変数 TEPST_DEV_PORT で変えられる（07 §2）

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'electron-vite'

// eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
import { devBuildDefine } from '../../scripts/dev-build'
// eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
import { devPort } from '../../scripts/dev-port'
// eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
import { releaseFeedDefine } from '../../scripts/release-feed'

export default defineConfig(({ command }) => ({
  main: {},
  preload: {
    build: {
      rolldownOptions: {
        // sandbox: true の preload は ES モジュールを読めない
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    plugins: [vue()],
    // 開発版だけ未実装の項目を出す（04 §5.5）
    define: { ...devBuildDefine(command), ...releaseFeedDefine() },
    server: {
      port: devPort(5174),
      // 空いている別のポートへ黙って移らない。worktree のポートの指定間違いに気づけるようにする
      strictPort: true,
    },
  },
}))
