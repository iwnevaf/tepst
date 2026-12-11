// 初版: Claude Code / Sonnet 5.5 / 2026-11-21 (#318)
// 本番ビルドの成果物に、開発版だけの項目（未実装の項目。04 §5.5）が含まれないことを確かめる。
// 使い方: `pnpm check:release-bundle`（Tauri 版・Electron 版の renderer の Vite のビルドだけを使うので、Rust・WASM は要らない）。
// 開発版のビルド（TEPST_DEV_BUILD=1）には含まれることも確かめ、検査が空振りしていないことを保証する。
// Web 版は、ビルドに WASM（build:wasm）が要るので対象外。設定は他の 2 つと同じ `devBuildDefine` を使う。

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { spawnCommandSync } from './spawn-command.ts'
// eslint-disable-next-line import-x/no-relative-packages -- scripts/ から packages/ の値を読む（接頭辞の正本を 1 か所にする）
import { DEV_PLACEHOLDER_PREFIX } from '../packages/app-core/src/dev-placeholders.ts'

/** 開発版だけの項目の ID の接頭辞（`packages/app-core/src/dev-placeholders.ts` と同じ値。正本はそちら） */
export const DEV_ONLY_MARKER = DEV_PLACEHOLDER_PREFIX

/**
 * 検査したビルドごとに出す行。verify:local の証跡が、この行の数を結果の数値（releaseBundleTargets）として読む
 * （scripts/verify-evidence.ts の extractMetrics。#327）。文言を変えたら、そちらの正規表現も直す
 */
export const okLine = (name: string): string =>
  `OK（${name}）: 本番ビルドに開発版だけの項目は含まれず、開発版のビルドには含まれる`

const walk = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  )

/** `dir` の下の JS・HTML・CSS で、マーカーを含むファイルの一覧 */
export const findMarker = (dir: string, marker = DEV_ONLY_MARKER): readonly string[] =>
  walk(dir).filter((file) => /\.(?:js|mjs|cjs|html|css)$/.test(file) && readFileSync(file, 'utf8').includes(marker))

interface Target {
  readonly name: string
  /** 出力先を受け取り、ビルドの pnpm の引数を返す（引用は spawnCommandSync が行う） */
  readonly pnpmArgs: (outDir: string) => readonly string[]
}

const TARGETS: readonly Target[] = [
  {
    name: 'tauri',
    pnpmArgs: (outDir) => [
      '--filter',
      '@tepst/app-tauri',
      'exec',
      'vite',
      'build',
      '--outDir',
      outDir,
      '--emptyOutDir',
    ],
  },
  {
    name: 'electron',
    // main・preload・renderer を同じ出力先の下に作る。検査はその全体を見る
    pnpmArgs: (outDir) => ['--filter', '@tepst/app-electron', 'exec', 'electron-vite', 'build', '--outDir', outDir],
  },
]

const build = (target: Target, outDir: string, isDevBuild: boolean): void => {
  const result = spawnCommandSync('pnpm', target.pnpmArgs(outDir), {
    stdio: 'inherit',
    env: { ...process.env, TEPST_DEV_BUILD: isDevBuild ? '1' : '', TEPST_BUNDLE_CHECK: '1' },
  })
  if (result.status !== 0) {
    throw new Error(`${target.name} のビルドに失敗しました（開発版=${String(isDevBuild)}）`)
  }
}

const main = (): void => {
  const root = mkdtempSync(join(tmpdir(), 'tepst-release-bundle-'))
  try {
    for (const target of TARGETS) {
      const release = join(root, target.name, 'release')
      const dev = join(root, target.name, 'dev')
      build(target, release, false)
      build(target, dev, true)
      const leaked = findMarker(release)
      if (leaked.length > 0) {
        throw new Error(
          `${target.name}: 本番ビルドに開発版だけの項目（${DEV_ONLY_MARKER}）が含まれています:\n${leaked.join('\n')}`,
        )
      }
      if (findMarker(dev).length === 0) {
        throw new Error(`${target.name}: 開発版のビルドに ${DEV_ONLY_MARKER} が見つかりません。検査が空振りしています`)
      }
      console.log(okLine(target.name))
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
}
