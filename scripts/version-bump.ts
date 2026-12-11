// 初版: Claude Code / Opus 5.5 / 2026-12-06 (#149)
// アプリの版を、版を書いているすべての場所でまとめて変える（07 §5）。
// 使い方:
//   pnpm version:bump <新しい版>   例: pnpm version:bump 1.0.0-alpha.1
//   pnpm version:bump --check      すべての場所の版がそろっているかを確かめる（変更しない）
// 対象: ルートの Cargo.toml（[workspace.package] の version）、Cargo.lock の workspace のメンバー、
// ルートと pnpm workspace の各パッケージの package.json、tauri.conf.json の version と bundle.windows.wix.version。
// wix.version は .msi の版で、SemVer のプレリリースを書けないので、X.Y.Z-alpha.N → X.Y.Z.N、X.Y.Z → X.Y.Z.0 に変える（07 §4.3）。
// 終了コード: 0 = 成功（--check ではそろっている）、1 = そろっていない・書き換えられない、2 = 使い方の誤り。

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 版を書いている 1 か所。`read` は今の版、`write` は版を変えた後の内容を返す */
interface Location {
  readonly file: string
  readonly label: string
  readonly read: (text: string) => string
  readonly write: (text: string, version: string) => string
}

/** 受け付ける版: 正式版 `X.Y.Z` か、アルファ版 `X.Y.Z-alpha.N`（.msi の版に変換できるもの） */
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-alpha\.(0|[1-9]\d*))?$/

/** .msi の版（ProductVersion）の各部分の上限。major・minor は 255、build と 4 つ目は 65535 */
const MSI_LIMITS = [255, 255, 65_535, 65_535] as const

/**
 * SemVer の版を .msi の版（数値 4 つ）に変える。受け付けない版なら例外を投げる。
 * `X.Y.Z-alpha.N` → `X.Y.Z.N`、`X.Y.Z` → `X.Y.Z.0`（07 §4.3）
 */
export const toMsiVersion = (version: string): string => {
  const match = VERSION_PATTERN.exec(version)
  if (match === null) {
    throw new Error(`版 ${version} は受け付けない。X.Y.Z か X.Y.Z-alpha.N で書く（.msi の版に変換できる形）`)
  }
  const parts = [match[1], match[2], match[3], match[4] ?? '0'].map(Number)
  for (const [index, part] of parts.entries()) {
    const limit = MSI_LIMITS[index] ?? 0
    if (part > limit) {
      throw new Error(
        `版 ${version} は .msi の版にできない（${String(index + 1)} つ目の数が ${String(limit)} を超える）`,
      )
    }
  }
  return parts.join('.')
}

/** 正規表現にちょうど 1 回当たることを確かめ、1 つ目のグループ（版）を返す */
const readOne = (text: string, pattern: RegExp, label: string): string => {
  const matches = [...text.matchAll(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`))]
  if (matches.length !== 1) {
    throw new Error(`${label} が見つからない、または複数ある（${String(matches.length)} 件）`)
  }
  return matches[0]?.[2] ?? ''
}

/** 正規表現の 2 つ目のグループ（版）を置き換える。1 つ目と 3 つ目のグループ（前後）は残す */
const writeOne = (text: string, pattern: RegExp, label: string, version: string): string => {
  readOne(text, pattern, label)
  return text.replace(pattern, (_all, before: string, _old: string, after: string) => `${before}${version}${after}`)
}

/** JSON の先頭の階層の `"version": "..."`（2 つの空白で字下げした行） */
const PACKAGE_VERSION = /^( {2}"version": ")([^"]*)(",?)$/m

/** tauri.conf.json の `bundle.windows.wix.version`（同じ行に書いた `"wix": { "version": "..." }`） */
const WIX_VERSION = /("wix":\s*\{\s*"version":\s*")([^"]*)(")/

/** Cargo.toml の `[workspace.package]` の節の `version = "..."` */
const workspaceVersionPattern = /^(\[workspace\.package\][^[]*?^version = ")([^"]*)(")$/ms

/** `pnpm-workspace.yaml` の `packages:` の glob（`dir/*` の形だけを扱う）から、package.json を持つディレクトリを返す */
export const workspacePackageDirs = (root: string): readonly string[] => {
  const yaml = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')
  const block = /^packages:\n((?:[ \t]+-[^\n]*\n?)+)/m.exec(yaml)?.[1] ?? ''
  const globs = [...block.matchAll(/-\s*['"]?([^'"\n]+?)['"]?\s*$/gm)].map((m) => m[1] ?? '')
  return globs.flatMap((glob) => {
    if (!glob.endsWith('/*') || glob.slice(0, -2).includes('*')) {
      throw new Error(`pnpm-workspace.yaml の ${glob} は扱えない（dir/* の形だけを扱う）`)
    }
    const parent = glob.slice(0, -2)
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(root, parent, entry.name, 'package.json')))
      .map((entry) => `${parent}/${entry.name}`)
      .toSorted()
  })
}

/**
 * Cargo.lock の workspace のメンバー（`source` の行が無い `[[package]]`）の版。
 * 依存（crates.io・Git）は `source` を持つので対象にしない
 */
const lockMemberBlocks = (text: string): readonly { readonly name: string; readonly version: string }[] =>
  text
    .split(/\n(?=\[\[package\]\]\n)/)
    .filter((block) => block.startsWith('[[package]]\n') && !/^source = /m.test(block))
    .map((block) => ({
      name: /^name = "([^"]*)"$/m.exec(block)?.[1] ?? '',
      version: /^version = "([^"]*)"$/m.exec(block)?.[1] ?? '',
    }))

const cargoLock: Location = {
  file: 'Cargo.lock',
  label: 'Cargo.lock の workspace のメンバーの version',
  read: (text) => {
    const members = lockMemberBlocks(text)
    const versions = [...new Set(members.map((member) => member.version))]
    if (members.length === 0 || versions.length !== 1) {
      const list = members.map((member) => `${member.name} ${member.version}`).join('、')
      throw new Error(
        `Cargo.lock の workspace のメンバーの版がそろっていない（${list === '' ? 'メンバーが無い' : list}）`,
      )
    }
    return versions[0] ?? ''
  },
  write: (text, version) =>
    text
      .split(/\n(?=\[\[package\]\]\n)/)
      .map((block) =>
        block.startsWith('[[package]]\n') && !/^source = /m.test(block)
          ? block.replace(/^version = "[^"]*"$/m, `version = "${version}"`)
          : block,
      )
      .join('\n'),
}

/** 版を書いている場所の一覧。`root` からの相対パスで返す */
export const versionLocations = (root: string): readonly Location[] => {
  const packageFiles = ['package.json', ...workspacePackageDirs(root).map((dir) => `${dir}/package.json`)]
  return [
    {
      file: 'Cargo.toml',
      label: 'Cargo.toml の [workspace.package] の version',
      read: (text) => readOne(text, workspaceVersionPattern, 'Cargo.toml の [workspace.package] の version'),
      write: (text, version) =>
        writeOne(text, workspaceVersionPattern, 'Cargo.toml の [workspace.package] の version', version),
    },
    cargoLock,
    ...packageFiles.map((file): Location => ({
      file,
      label: `${file} の version`,
      read: (text) => readOne(text, PACKAGE_VERSION, `${file} の version`),
      write: (text, version) => writeOne(text, PACKAGE_VERSION, `${file} の version`, version),
    })),
    {
      file: 'apps/tauri/src-tauri/tauri.conf.json',
      label: 'tauri.conf.json の version',
      read: (text) => readOne(text, PACKAGE_VERSION, 'tauri.conf.json の version'),
      write: (text, version) => writeOne(text, PACKAGE_VERSION, 'tauri.conf.json の version', version),
    },
    {
      file: 'apps/tauri/src-tauri/tauri.conf.json',
      label: 'tauri.conf.json の bundle.windows.wix.version（.msi の版）',
      // 比べやすいよう、SemVer の版ではなく .msi の版のまま返す。checkVersions が変換して比べる
      read: (text) => readOne(text, WIX_VERSION, 'tauri.conf.json の bundle.windows.wix.version'),
      write: (text, version) =>
        writeOne(text, WIX_VERSION, 'tauri.conf.json の bundle.windows.wix.version', toMsiVersion(version)),
    },
  ]
}

const isWix = (location: Location): boolean => location.label.includes('wix')

export interface CheckResult {
  /** ルートの package.json の版（基準） */
  readonly version: string
  /** そろっていない場所の説明。空ならそろっている */
  readonly problems: readonly string[]
}

/** すべての場所の版が、ルートの package.json の版とそろっているかを確かめる */
export const checkVersions = (root: string): CheckResult => {
  const locations = versionLocations(root)
  const rootPackage = locations.find((location) => location.file === 'package.json')
  if (rootPackage === undefined) {
    throw new Error('ルートの package.json が対象に無い')
  }
  const version = rootPackage.read(readFileSync(join(root, 'package.json'), 'utf8'))
  const problems: string[] = []
  let expectedMsi: string | undefined
  try {
    expectedMsi = toMsiVersion(version)
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error))
  }
  for (const location of locations) {
    let actual: string
    try {
      actual = location.read(readFileSync(join(root, location.file), 'utf8'))
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error))
      continue
    }
    const expected = isWix(location) ? expectedMsi : version
    if (expected !== undefined && actual !== expected) {
      problems.push(`${location.label} が ${actual}（${expected} であるべき）`)
    }
  }
  return { version, problems }
}

/**
 * すべての場所の版を `version` に変える。書き換える前にすべての場所を読み、1 か所でも読めなければ何も書かない。
 * 変えたファイルの一覧（`root` からの相対パス）を返す
 */
export const bumpVersion = (root: string, version: string): readonly string[] => {
  toMsiVersion(version)
  const locations = versionLocations(root)
  const contents = new Map<string, string>()
  for (const location of locations) {
    const text = contents.get(location.file) ?? readFileSync(join(root, location.file), 'utf8')
    location.read(text)
    contents.set(location.file, location.write(text, version))
  }
  const changed: string[] = []
  for (const [file, text] of contents) {
    const path = join(root, file)
    if (readFileSync(path, 'utf8') !== text) {
      writeFileSync(path, text)
      changed.push(relative(root, path).replaceAll('\\', '/'))
    }
  }
  return changed
}

const main = (): void => {
  const args = process.argv.slice(2)
  const root = process.cwd()
  if (args.length === 1 && args[0] === '--check') {
    const { version, problems } = checkVersions(root)
    if (problems.length > 0) {
      console.error(`版がそろっていない（基準はルートの package.json の ${version}）:`)
      for (const problem of problems) {
        console.error(`- ${problem}`)
      }
      process.exit(1)
    }
    console.log(`OK: すべての場所の版が ${version}（.msi の版は ${toMsiVersion(version)}）`)
    return
  }
  const version = args[0] ?? ''
  if (args.length !== 1 || version.startsWith('-')) {
    console.error('使い方: pnpm version:bump <新しい版>（例: 1.0.0-alpha.1） | pnpm version:bump --check')
    process.exit(2)
  }
  try {
    toMsiVersion(version)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  }
  const before = checkVersions(root)
  if (before.problems.length > 0) {
    console.error('変える前の版がそろっていない。先に直すか、pnpm version:bump --check で場所を確かめる:')
    for (const problem of before.problems) {
      console.error(`- ${problem}`)
    }
    process.exit(1)
  }
  if (before.version === version) {
    console.error(`版はすでに ${version}`)
    process.exit(1)
  }
  const changed = bumpVersion(root, version)
  console.log(`版を ${before.version} から ${version} に変えた（.msi の版は ${toMsiVersion(version)}）:`)
  for (const file of changed) {
    console.log(`- ${file}`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
}
