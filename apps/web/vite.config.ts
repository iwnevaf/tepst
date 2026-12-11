// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#26)
// Web 版のビルド設定。開発サーバーのポートは環境変数 TEPST_DEV_PORT で変えられる（07 §2）

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'

// eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
import { devBuildDefine } from '../../scripts/dev-build'
// eslint-disable-next-line import-x/no-relative-packages -- scripts/ はパッケージではなく、公開名で import できない
import { devPort } from '../../scripts/dev-port'

const thirdPartyLicensesPath = fileURLToPath(
  new URL('../../resources/licenses/THIRD-PARTY-LICENSES.txt', import.meta.url),
)

/** Web 版の配布物（dist/）にも第三者ライセンス一覧のテキストを含める（07 §4） */
const thirdPartyLicensesPlugin = (): Plugin => ({
  name: 'tepst-third-party-licenses',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'THIRD-PARTY-LICENSES.txt',
      source: readFileSync(thirdPartyLicensesPath, 'utf8'),
    })
  },
})

export default defineConfig(({ command }) => ({
  plugins: [vue(), thirdPartyLicensesPlugin()],
  // 開発版だけ未実装の項目を出す（04 §5.5）
  define: devBuildDefine(command),
  resolve: {
    alias: {
      // build:wasm の生成物。型は src/tepst-wasm.d.ts
      'tepst-wasm': fileURLToPath(new URL('src/wasm/tepst_wasm.js', import.meta.url)),
    },
  },
  worker: { format: 'es' },
  server: {
    port: devPort(5173),
    // 空いている別のポートへ黙って移らない。worktree のポートの指定間違いに気づけるようにする
    strictPort: true,
  },
}))
