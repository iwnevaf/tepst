// 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#119)

import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

import { _electron, test as base } from '@playwright/test'

import type { ElectronApplication, Page } from '@playwright/test'

const appDir = join(import.meta.dirname, '../../apps/electron')
const requireElectron = createRequire(join(appDir, 'package.json'))

interface Fixtures {
  electronApp: ElectronApplication
  window: Page
  launchTimer: { startedAt: number }
}

export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern -- Playwright の fixture は依存なしでも分割代入が必要
  launchTimer: async ({}, use) => {
    await use({ startedAt: 0 })
  },
  electronApp: async ({ launchTimer }, use, testInfo) => {
    const profile = testInfo.outputPath('profile')
    await mkdir(profile, { recursive: true })
    const env = { ...process.env }
    delete env.ELECTRON_RENDERER_URL
    delete env.TEPST_DEVTOOLS
    // Electron ベースの IDE 等から実行したときに引き継がれると、Electron が Node.js モードで起動して失敗するため除去する（#406）
    delete env.ELECTRON_RUN_AS_NODE
    launchTimer.startedAt = performance.now()
    const electronApp = await _electron.launch({
      cwd: appDir,
      executablePath: requireElectron('electron') as string,
      args: ['.', `--user-data-dir=${profile}`],
      chromiumSandbox: true,
      env: Object.fromEntries(
        Object.entries(env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
      ),
    })
    // テストの中でウィンドウを閉じてアプリが終わったときは、終了の処理を省く（#148 の閉じる確認）。
    const lifetime = { isClosed: false }
    electronApp.once('close', () => {
      lifetime.isClosed = true
    })
    try {
      await use(electronApp)
    } finally {
      if (!lifetime.isClosed) {
        // 未保存の文書で閉じる操作を止めていても、テスト終了時はアプリを閉じる。
        await electronApp.evaluate(({ BrowserWindow: browserWindow }) => {
          for (const window of browserWindow.getAllWindows()) window.removeAllListeners('close')
        })
        await electronApp.close()
      }
    }
  },
  window: async ({ electronApp }, use) => {
    await use(await electronApp.firstWindow())
  },
})

export { expect } from '@playwright/test'
