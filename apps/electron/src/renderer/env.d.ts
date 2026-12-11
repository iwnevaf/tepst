// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)

import type { TepstElectronApi } from '../shared/ipc'

declare global {
  interface Window {
    /** preload が公開する API */
    readonly tepstElectron: TepstElectronApi
  }

  /** ビルド時に置き換わる、開発版かどうか（electron.vite.config.ts の `define`。04 §5.5）。入口だけが読む */
  // eslint-disable-next-line @typescript-eslint/naming-convention -- ビルドが置き換える定数の名前で、変えられない
  const __TEPST_DEV_BUILD__: boolean

  /** ビルド時に置き換わる、アプリのビルド識別子（electron.vite.config.ts の `define`。04 §5.5・#397）。入口だけが読む */
  // eslint-disable-next-line @typescript-eslint/naming-convention -- ビルドが置き換える定数の名前で、変えられない
  const __TEPST_BUILD_ID__: string | null

  /** ビルド時に設定する、公開 Release の一覧 API。 */
  // eslint-disable-next-line @typescript-eslint/naming-convention -- ビルドが置き換える定数の名前で、変えられない
  const __TEPST_RELEASES_API_URL__: string
}
