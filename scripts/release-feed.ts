// 初版: Codex / GPT-6.2 Sol / 2026-12-10 (#139)

// eslint-disable-next-line import-x/no-relative-packages -- 配布用 URL の正本は Electron のパッケージ情報にある
import electronPackage from '../apps/electron/package.json' with { type: 'json' }

/** Vite が置き換える定数の名前。 */
const RELEASES_API_URL_CONSTANT = '__TEPST_RELEASES_API_URL__'

/** デスクトップのビルドは配布メタデータと同じ公開リポジトリを使う。 */
export const releaseFeedDefine = (): Record<string, string> => ({
  [RELEASES_API_URL_CONSTANT]: JSON.stringify(
    new URL(`/repos${new URL(electronPackage.homepage).pathname}/releases`, 'https://api.github.com').href,
  ),
})
