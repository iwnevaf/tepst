// 初版: Claude Code / Opus 5.5 / 2026-12-06 (#149)
// 公開リポジトリの Release に載せるリリースノートの定型の部分を作る（07 §4・§5）。
// 使い方: `pnpm release:notes [--version <版>] [--out <ファイル>]`。版を省くとルートの package.json の版を使う。
// --out を省くと標準出力に書く。変更点の一覧は含めない（必要なら、下書きを公開する前に書き足す）。
// 公開する文章なので、開発リポジトリの Issue 番号（`#N` の形は公開リポジトリの Issue へのリンクになる）・
// 開発の運用・以前の版の話を書かない（10 §6）。

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { toMsiVersion } from './version-bump.ts'

/** アルファ版（`X.Y.Z-alpha.N`）か */
export const isAlpha = (version: string): boolean => version.includes('-alpha.')

/** `version` のリリースノート（Markdown）。受け付けない版なら例外を投げる */
export const releaseNotes = (version: string): string => {
  // .msi の版に変換できない版は、配布物を作れないので受け付けない
  toMsiVersion(version)
  const lines: string[] = [`# Tepst ${version}`, '']
  if (isAlpha(version)) {
    lines.push(
      '> [!WARNING]',
      '> アルファ版です。機能と保存の形式は、正式版までに変わります。',
      '> **このアルファ版で保存した文書が、後の版で読めなくなることがあります。** 大切な文書は、PDF にも書き出して残してください。',
      '',
    )
  }
  lines.push(
    '## 配布物',
    '',
    '| ファイル | 対象 |',
    '|---|---|',
    '| `.msi` | Windows（x64）のインストーラー |',
    '| `.AppImage` | Linux（x64）。インストールせずに実行できる |',
    '| `.pkg.tar.zst` | Arch Linux とその派生（x64）のパッケージ |',
    '| `SHA256SUMS.txt` | 上の配布物の SHA-256 のチェックサム |',
    '',
    'ダウンロードしたファイルは、`SHA256SUMS.txt` と同じディレクトリで `sha256sum -c --ignore-missing SHA256SUMS.txt`（Windows の PowerShell では `Get-FileHash <ファイル>`）を実行して、チェックサムが一致することを確かめられます。',
    '',
    '## インストール',
    '',
    '### Windows（.msi）',
    '',
    '- インストーラーにはコード署名をしていません。実行すると Microsoft Defender SmartScreen の警告が出るので、「詳細情報」を押してから「実行」を押してください。',
    '- WebView2 が無い環境では、インストールの途中で取得して導入します（インターネットへの接続が要ります）。',
    '- `.msi` は、インストール済みの版を置き換えて入れる設定にしています。**この設定のため、古い版の `.msi` を実行したときも、確認なしに古い版へ置き換わることがあります。**',
    '',
    '### Linux（.AppImage）',
    '',
    '- 実行の権限を付けてから起動します（`chmod +x <ファイル>`）。',
    '- FUSE 2 が要ります。無いと「AppImages require FUSE to run」と出て起動しません。Arch Linux 系では `fuse2`、Ubuntu 24.04 以降では `libfuse2t64` を入れてください。',
    '- `.tepst` のファイルの関連付けは、AppImage を起動するだけでは登録されません。',
    '- Ubuntu 24.04 以降の既定の設定のように、非特権のユーザー名前空間が制限された環境では、AppImage は Electron のサンドボックスを無効にして起動します。このときは起動の後に警告を表示します。出所の分からない文書を開くときは注意してください。',
    '',
    '### Linux（.pkg.tar.zst）',
    '',
    '- `sudo pacman -U <ファイル>` でインストールします。`.tepst` のファイルの関連付けも登録されます。',
    '',
  )
  return lines.join('\n')
}

const main = (): void => {
  const args = process.argv.slice(2)
  const valueOf = (name: string): string | undefined => {
    const index = args.indexOf(name)
    return index === -1 ? undefined : (args[index + 1] ?? '')
  }
  const known = new Set(['--version', '--out'])
  const unknown = args.filter(
    (arg, index) => arg.startsWith('-') && !known.has(arg) && !known.has(args[index - 1] ?? ''),
  )
  const versionArg = valueOf('--version')
  const out = valueOf('--out')
  if (unknown.length > 0 || versionArg === '' || out === '') {
    console.error('使い方: pnpm release:notes [--version <版>] [--out <ファイル>]')
    process.exit(2)
  }
  const version =
    versionArg ?? (JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }).version
  let notes: string
  try {
    notes = releaseNotes(version)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  }
  if (out === undefined) {
    process.stdout.write(notes)
  } else {
    writeFileSync(out, notes)
    console.log(`リリースノートを書き出した: ${out}（${version}）`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
}
