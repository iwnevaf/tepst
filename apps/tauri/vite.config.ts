// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#28)
// Windows 版のビルド設定。開発サーバーのポートは環境変数 TEPST_DEV_PORT で変えられる（07 §2）

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

// eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
import { devBuildDefine } from '../../scripts/dev-build'
// eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
import { devPort, TAURI_DEFAULT_DEV_PORT } from '../../scripts/dev-port'
// eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
import { releaseFeedDefine } from '../../scripts/release-feed'

export default defineConfig(({ command }) => ({
  plugins: [vue()],
  // 開発版だけ未実装の項目を出す（04 §5.5）
  define: { ...devBuildDefine(command), ...releaseFeedDefine() },
  // src-tauri の中の変更で Vite を再起動させない（Rust の変更は tauri dev が見ている）
  server: {
    port: devPort(TAURI_DEFAULT_DEV_PORT),
    // devUrl と違うポートに移ると、窓が開発サーバーにつながらない
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
}))
