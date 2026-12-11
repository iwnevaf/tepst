// 初版: Claude Code / Sonnet 5.5 / 2026-11-21 (#318)

/** ビルド時に置き換わる、開発版かどうか（vite.config.ts の `define`。04 §5.5）。入口だけが読む */
// eslint-disable-next-line @typescript-eslint/naming-convention -- ビルドが置き換える定数の名前で、変えられない
declare const __TEPST_DEV_BUILD__: boolean

/** ビルド時に置き換わる、アプリのビルド識別子（vite.config.ts の `define`。04 §5.5・#397）。入口だけが読む */
// eslint-disable-next-line @typescript-eslint/naming-convention -- ビルドが置き換える定数の名前で、変えられない
declare const __TEPST_BUILD_ID__: string | null

/** ビルド時に設定する、公開 Release の一覧 API。 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- ビルドが置き換える定数の名前で、変えられない
declare const __TEPST_RELEASES_API_URL__: string
