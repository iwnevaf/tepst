// 初版: Claude Code / Sonnet 5.5 / 2026-11-21 (#318)

import { execFileSync } from 'node:child_process'

/** ビルド時に置き換わる定数の名前。`apps/*` の入口だけが読む（04 §5.5） */
export const DEV_BUILD_CONSTANT = '__TEPST_DEV_BUILD__'

/** ビルド時に置き換わるビルド識別子の定数の名前。`apps/*` の入口だけが読む（04 §5.5・#397） */
export const APP_BUILD_ID_CONSTANT = '__TEPST_BUILD_ID__'

const runGit = (args: readonly string[], cwd?: string): string | null => {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

/**
 * ビルド識別子（Git コミットハッシュ先頭 8 桁＋未コミット変更の `-dirty`）を返す。
 * 環境変数 `TEPST_BUILD_ID` が非空ならそちらを優先する。
 * Rust 側（`crates/tepst-render/build.rs`）と完全に同じ規則で求める（#397）。
 */
export const resolveBuildId = (
  options: { readonly env?: string | undefined; readonly cwd?: string } = {},
): string | null => {
  const envId = (options.env ?? process.env.TEPST_BUILD_ID)?.trim()
  if (envId !== undefined && envId !== '') {
    return envId
  }

  const head = runGit(['rev-parse', 'HEAD'], options.cwd)?.trim()
  if (head === undefined || !/^[0-9a-f]{40}$/i.test(head)) {
    return null
  }
  const shortSha = head.slice(0, 8).toLowerCase()

  const status = runGit(['status', '--porcelain', '--untracked-files=no'], options.cwd)
  if (status === null) {
    return null
  }
  return status.trim() === '' ? shortSha : `${shortSha}-dirty`
}

/**
 * 開発版かどうか（Vite の `define` に渡す値）。開発サーバー（`pnpm dev:*`）だけを開発版にし、
 * 配布するビルド（アルファ版を含む）はすべて本番版にする。
 * 本番ビルドに未実装の項目が入らないことを確かめるため（`pnpm check:release-bundle`）だけ、
 * 環境変数 `TEPST_DEV_BUILD=1` でビルドを開発版にできる。
 * この環境変数がシェルに残ったまま配布用のビルドをすると、黙って開発版になるので、検査以外では警告する。
 */
export const devBuildDefine = (
  command: 'serve' | 'build',
  override = process.env.TEPST_DEV_BUILD,
  warn: (message: string) => void = (message) => {
    console.warn(message)
  },
  isBundleCheck = process.env.TEPST_BUNDLE_CHECK === '1',
  buildId: string | null = resolveBuildId(),
): Record<typeof DEV_BUILD_CONSTANT | typeof APP_BUILD_ID_CONSTANT, string> => {
  if (command === 'build' && override === '1' && !isBundleCheck) {
    warn(
      '警告: TEPST_DEV_BUILD=1 のため、このビルドは開発版です（未実装の項目を含みます）。配布には使わないでください。',
    )
  }
  return {
    [DEV_BUILD_CONSTANT]: JSON.stringify(command === 'serve' || override === '1'),
    [APP_BUILD_ID_CONSTANT]: JSON.stringify(buildId),
  }
}
