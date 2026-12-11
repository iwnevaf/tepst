// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#26)

/** Tauri 版の開発サーバーの既定のポート。`tauri.conf.json` の `devUrl` と同じ値 */
export const TAURI_DEFAULT_DEV_PORT = 5175

/**
 * 開発サーバーのポートを環境変数 `TEPST_DEV_PORT` から読む（07 §2）。
 * 未設定か空なら `fallback` を使う。ポートとして読めない値なら、別のポートで黙って起動せずに失敗する。
 */
export const devPort = (fallback: number, value = process.env.TEPST_DEV_PORT): number => {
  if (value === undefined || value === '') {
    return fallback
  }
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`TEPST_DEV_PORT の値が正しくありません: ${value}`)
  }
  return port
}
