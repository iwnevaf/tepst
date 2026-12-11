// 初版: Antigravity / Gemini 4 Neon / 2026-11-26 (#147)
// 第三者ライセンス一覧を生成する（docs/07_build_and_release.md §4）。
// 使い方: `pnpm gen:licenses`
// - Rust 依存: `cargo about generate --format json --config about.toml --workspace --locked`
// - npm 本番依存: `pnpm ls -r --prod --depth 99 --json` ＋ Electron ランタイム（apps/electron/node_modules/electron）を `license-checker` で収集
// - 同梱フォント: `docs/07_build_and_release.md §4.2` と `resources/fonts/*` のライセンスファイル
// 出力:
// - `packages/app-core/src/licenses/third-party-licenses.json`（アプリ内の「バージョン情報」ダイアログ用）
// - `resources/licenses/THIRD-PARTY-LICENSES.txt`（配布物同梱用）

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { spawnCommandSync } from './spawn-command.ts'

export interface AppLicenseInfo {
  readonly name: string
  readonly license: string
  readonly copyright: string
  readonly licenseTextId: string
}

export interface LicenseEntry {
  readonly name: string
  readonly version: string
  readonly license: string
  readonly copyright?: string
  readonly authors?: string
  readonly repository?: string
  readonly licenseTextIds: readonly string[]
}

export interface ProdPackageInfo {
  readonly name: string
  readonly version: string
  readonly dir: string
}

export interface ThirdPartyLicenses {
  readonly app: AppLicenseInfo
  readonly fonts: readonly LicenseEntry[]
  readonly rust: readonly LicenseEntry[]
  readonly npm: readonly LicenseEntry[]
  readonly licenseTexts: Readonly<Record<string, string>>
}

export interface LicenseTextStore {
  add: (rawText: string) => string
  entries: () => Record<string, string>
}

export interface RawNpmPackageRecord {
  readonly key: string
  readonly licenses?: string | readonly string[]
  readonly publisher?: string
  readonly repository?: string
  readonly licenseFile?: string
}

interface CargoAboutCrate {
  readonly name: string
  readonly version: string
  readonly authors?: readonly string[] | null
  readonly license?: string | null
  readonly repository?: string | null
}

/** `cargo about` の JSON 出力のキー（snake_case なので、命名規約の外の名前として定数にする） */
const USED_BY = 'used_by'
const WORKSPACE_MEMBERS = 'workspace_members'

const SPDX_MIT_TEXT = [
  'MIT License',
  '',
  'Permission is hereby granted, free of charge, to any person obtaining a copy',
  'of this software and associated documentation files (the "Software"), to deal',
  'in the Software without restriction, including without limitation the rights',
  'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
  'copies of the Software, and to permit persons to whom the Software is',
  'furnished to do so, subject to the following conditions:',
  '',
  'The above copyright notice and this permission notice shall be included in all',
  'copies or substantial portions of the Software.',
  '',
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
  'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
  'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
  'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
  'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
  'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
  'SOFTWARE.',
].join('\n')

/** パッケージ内にライセンスファイルが無いとき、SPDX の標準許諾文面で補う表 */
export const DEFAULT_FALLBACK_LICENSE_TEXTS: Readonly<Record<string, string>> = {
  MIT: SPDX_MIT_TEXT,
}

interface CargoAboutLicense {
  readonly id: string
  readonly name: string
  readonly text: string
  readonly [USED_BY]: readonly { readonly crate: CargoAboutCrate }[]
}

interface CargoAboutOutput {
  readonly licenses: readonly CargoAboutLicense[]
}

interface CargoMetadataNoDeps {
  readonly [WORKSPACE_MEMBERS]: readonly string[]
  readonly packages: readonly {
    readonly id: string
    readonly name: string
    readonly dependencies: readonly {
      readonly name: string
      readonly kind: string | null
      readonly optional: boolean
    }[]
  }[]
}

export interface PnpmDepNode {
  readonly version?: string
  readonly path?: string
  readonly dependencies?: Readonly<Record<string, PnpmDepNode>>
}

export interface PnpmWorkspaceEntry {
  readonly dependencies?: Readonly<Record<string, PnpmDepNode>>
}

const compareCodePoint = (a: string, b: string): number => {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

const compareEntry = (a: LicenseEntry, b: LicenseEntry): number =>
  compareCodePoint(a.name, b.name) || compareCodePoint(a.version, b.version)

/** ライセンス本文の改行を LF に統一し、前後の空白を除く */
export const normalizeLicenseText = (text: string): string =>
  text.replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim()

/** 本文の SHA-256 先頭 12 桁を ID にして重複排除するストアを作る */
export const createLicenseTextStore = (): LicenseTextStore => {
  const texts = new Map<string, string>()

  const add = (rawText: string): string => {
    const normalized = normalizeLicenseText(rawText)
    const base = `txt-${createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12)}`
    let id = base
    let suffix = 2
    while (texts.has(id) && texts.get(id) !== normalized) {
      id = `${base}-${String(suffix)}`
      suffix += 1
    }
    if (!texts.has(id)) {
      texts.set(id, normalized)
    }
    return id
  }

  const entries = (): Record<string, string> => {
    const sortedKeys = [...texts.keys()].toSorted(compareCodePoint)
    const result: Record<string, string> = {}
    for (const key of sortedKeys) {
      const value = texts.get(key)
      if (value !== undefined) result[key] = value
    }
    return result
  }

  return { add, entries }
}

/**
 * 同梱フォントのライセンス一覧を作る（`docs/07_build_and_release.md §4.2`）。
 * XITS のフォント内部の name テーブル（ID 13）は古い STIX の文言のままなので、`XITS-OFL.txt` を正本とする。
 */
export const buildFontEntries = (fontsDir: string, store: LicenseTextStore): LicenseEntry[] => {
  const xitsText = readFileSync(join(fontsDir, 'XITS-OFL.txt'), 'utf8')
  const xitsCopyright = normalizeLicenseText(xitsText)
    .split('\n\n')[0]
    ?.split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ')
  const notoText = readFileSync(join(fontsDir, 'Noto-OFL.txt'), 'utf8')
  const dejavuText = readFileSync(join(fontsDir, 'DejaVu-LICENSE.txt'), 'utf8')

  const xitsId = store.add(xitsText)
  const notoId = store.add(notoText)
  const dejavuId = store.add(dejavuText)

  return [
    {
      name: 'DejaVu Sans Mono',
      version: '2.37',
      license: 'Bitstream Vera / Arev (DejaVu changes in public domain)',
      copyright:
        'Copyright (c) 2003 by Bitstream, Inc. All Rights Reserved. / Copyright (c) 2006 by Tavmjong Bah. All Rights Reserved. / DejaVu changes are in public domain',
      repository: 'https://github.com/dejavu-fonts/dejavu-fonts',
      licenseTextIds: [dejavuId],
    },
    {
      name: 'Noto Sans JP',
      version: '2.004',
      license: 'OFL-1.1',
      copyright: '© 2014-2021 Adobe (http://www.adobe.com/).',
      repository: 'https://github.com/notofonts/noto-cjk',
      licenseTextIds: [notoId],
    },
    {
      name: 'Noto Serif JP',
      version: '2.003',
      license: 'OFL-1.1',
      copyright: '© 2017-2024 Adobe (http://www.adobe.com/).',
      repository: 'https://github.com/notofonts/noto-cjk',
      licenseTextIds: [notoId],
    },
    {
      name: 'XITS / XITS Math',
      version: '1.302',
      license: 'OFL-1.1 (RFN: STIX Fonts, TM Math)',
      ...(xitsCopyright !== undefined && xitsCopyright !== '' ? { copyright: xitsCopyright } : {}),
      repository: 'https://github.com/aliftype/xits',
      licenseTextIds: [xitsId],
    },
  ]
}

/** `cargo about generate --format json` の出力から Rust クレート一覧を作る */
export const parseCargoAboutJson = (jsonText: string, store: LicenseTextStore): LicenseEntry[] => {
  const parsed = JSON.parse(jsonText) as CargoAboutOutput
  const grouped = new Map<
    string,
    {
      readonly name: string
      readonly version: string
      readonly licenseIds: Set<string>
      readonly expr: string | undefined
      readonly authors: readonly string[]
      readonly repository: string | undefined
      readonly textIds: Set<string>
    }
  >()

  for (const license of parsed.licenses) {
    const textId = store.add(license.text)
    for (const usage of license[USED_BY]) {
      const crate = usage.crate
      const key = `${crate.name}@${crate.version}`
      let entry = grouped.get(key)
      if (entry === undefined) {
        entry = {
          name: crate.name,
          version: crate.version,
          licenseIds: new Set(),
          expr: crate.license?.trim() || undefined,
          authors: crate.authors?.map((author) => author.trim()).filter((author) => author !== '') ?? [],
          repository: crate.repository?.trim() || undefined,
          textIds: new Set(),
        }
        grouped.set(key, entry)
      }
      entry.licenseIds.add(license.id)
      entry.textIds.add(textId)
    }
  }

  return [...grouped.values()]
    .map((entry): LicenseEntry => {
      const authors = entry.authors.length > 0 ? entry.authors.join(', ') : undefined
      return {
        name: entry.name,
        version: entry.version,
        license: entry.expr ?? [...entry.licenseIds].toSorted(compareCodePoint).join(' / '),
        ...(authors !== undefined ? { authors } : {}),
        ...(entry.repository !== undefined ? { repository: entry.repository } : {}),
        licenseTextIds: [...entry.textIds].toSorted(compareCodePoint),
      }
    })
    .toSorted(compareEntry)
}

const splitPackageKey = (key: string): { readonly name: string; readonly version: string } => {
  const atIndex = key.lastIndexOf('@')
  if (atIndex <= 0) {
    return { name: key, version: '' }
  }
  return { name: key.slice(0, atIndex), version: key.slice(atIndex + 1) }
}

const formatNpmLicense = (licenses: string | readonly string[] | undefined): string => {
  if (licenses === undefined) return 'UNKNOWN'
  if (typeof licenses === 'string') {
    const trimmed = licenses.trim()
    return trimmed === '' ? 'UNKNOWN' : trimmed
  }
  const joined = licenses
    .map((item) => item.trim())
    .filter((item) => item !== '')
    .join(' / ')
  return joined === '' ? 'UNKNOWN' : joined
}

/** `license-checker` の収集結果から npm パッケージ一覧を正規化して作る */
export const normalizeNpmPackages = (
  records: readonly RawNpmPackageRecord[],
  readLicenseFile: (path: string) => string,
  store: LicenseTextStore,
  fallbackTexts: Readonly<Record<string, string>> = DEFAULT_FALLBACK_LICENSE_TEXTS,
): LicenseEntry[] => {
  const grouped = new Map<
    string,
    {
      readonly name: string
      readonly version: string
      readonly license: string
      readonly authors: string | undefined
      readonly repository: string | undefined
      readonly textIds: Set<string>
    }
  >()

  for (const record of records) {
    const { name, version } = splitPackageKey(record.key)
    const id = `${name}@${version}`
    let entry = grouped.get(id)
    if (entry === undefined) {
      entry = {
        name,
        version,
        license: formatNpmLicense(record.licenses),
        authors: record.publisher?.trim() || undefined,
        repository: record.repository?.trim() || undefined,
        textIds: new Set(),
      }
      grouped.set(id, entry)
    }
    if (record.licenseFile !== undefined && record.licenseFile.trim() !== '') {
      entry.textIds.add(store.add(readLicenseFile(record.licenseFile)))
    }
  }

  for (const entry of grouped.values()) {
    if (entry.textIds.size === 0) {
      const fallback = fallbackTexts[entry.license]
      if (fallback !== undefined) {
        entry.textIds.add(store.add(fallback))
      }
    }
  }

  return [...grouped.values()]
    .map((entry): LicenseEntry => ({
      name: entry.name,
      version: entry.version,
      license: entry.license,
      ...(entry.authors !== undefined ? { authors: entry.authors } : {}),
      ...(entry.repository !== undefined ? { repository: entry.repository } : {}),
      licenseTextIds: [...entry.textIds].toSorted(compareCodePoint),
    }))
    .toSorted(compareEntry)
}

const formatPlainEntry = (entry: LicenseEntry): string => {
  const lines = [`- ${entry.name} ${entry.version} — ${entry.license}`]
  if (entry.copyright !== undefined) lines.push(`  Copyright: ${entry.copyright}`)
  if (entry.authors !== undefined) lines.push(`  Authors: ${entry.authors}`)
  if (entry.repository !== undefined) lines.push(`  Repository: ${entry.repository}`)
  if (entry.licenseTextIds.length > 0) lines.push(`  License text: ${entry.licenseTextIds.join(', ')}`)
  return lines.join('\n')
}

/** 配布物に同梱する `THIRD-PARTY-LICENSES.txt` を生成する */
export const renderPlainTextNotice = (data: ThirdPartyLicenses): string => {
  const lines: string[] = [
    `${data.app.name} Third-Party Licenses`,
    '========================================',
    '',
    `Application: ${data.app.name}`,
    `License: ${data.app.license}`,
    `Copyright: ${data.app.copyright}`,
    `License text: ${data.app.licenseTextId}`,
    '',
    `## Bundled Fonts (${String(data.fonts.length)})`,
    '',
    ...data.fonts.map(formatPlainEntry),
    '',
    `## Rust Dependencies (${String(data.rust.length)})`,
    '',
    ...data.rust.map(formatPlainEntry),
    '',
    `## JavaScript / TypeScript Dependencies (${String(data.npm.length)})`,
    '',
    ...data.npm.map(formatPlainEntry),
    '',
    '## License Texts',
    '',
  ]

  for (const id of Object.keys(data.licenseTexts).toSorted(compareCodePoint)) {
    const text = data.licenseTexts[id]
    if (text === undefined) continue
    lines.push(`### [${id}]`, '', text, '')
  }

  return `${lines.join('\n').trimEnd()}\n`
}

/** `pnpm ls` の出力から製品版 npm パッケージ一覧を取り出す。存在しないパスがあれば例外にする */
export const extractProdPackages = (
  workspaces: readonly PnpmWorkspaceEntry[],
  fsOps: { readonly exists: (path: string) => boolean; readonly realpath: (path: string) => string } = {
    exists: existsSync,
    realpath: realpathSync,
  },
): ProdPackageInfo[] => {
  const byDir = new Map<string, ProdPackageInfo>()

  const walk = (deps: Readonly<Record<string, PnpmDepNode>> | undefined): void => {
    if (deps === undefined) return
    for (const [name, node] of Object.entries(deps)) {
      if (node.path !== undefined && !name.startsWith('@tepst/')) {
        if (!fsOps.exists(node.path)) {
          throw new Error(
            `依存パッケージ ${name}@${node.version ?? ''} のパスが見つかりません（${node.path}）。pnpm install を実行してから再実行してください`,
          )
        }
        const dir = fsOps.realpath(node.path)
        if (!byDir.has(dir)) {
          byDir.set(dir, { name, version: node.version ?? '', dir })
        }
      }
      walk(node.dependencies)
    }
  }

  for (const workspace of workspaces) {
    walk(workspace.dependencies)
  }

  return [...byDir.values()].toSorted(
    (a, b) =>
      compareCodePoint(a.name, b.name) || compareCodePoint(a.version, b.version) || compareCodePoint(a.dir, b.dir),
  )
}

/** 全ワークスペースの本番依存と Electron 本体のディレクトリ・版一覧を収集する */
export const collectProdPackages = (root: string): ProdPackageInfo[] => {
  const result = spawnCommandSync('pnpm', ['ls', '-r', '--prod', '--depth', '99', '--json'], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) {
    throw new Error(`pnpm ls failed: ${result.stderr}`)
  }
  const workspaces = JSON.parse(result.stdout) as readonly PnpmWorkspaceEntry[]
  const packages = extractProdPackages(workspaces)

  // Electron 版の本番ランタイム本体は apps/electron の devDependencies に置かれている（07 §4.1）
  const electronDir = join(root, 'apps', 'electron', 'node_modules', 'electron')
  if (!existsSync(electronDir)) {
    throw new Error(
      'apps/electron/node_modules/electron が見つかりません。pnpm install を実行してから再実行してください',
    )
  }
  const resolvedElectronDir = realpathSync(electronDir)
  const electronPkg = JSON.parse(readFileSync(join(resolvedElectronDir, 'package.json'), 'utf8')) as {
    readonly name?: string
    readonly version?: string
  }
  const all = packages.some((pkg) => pkg.dir === resolvedElectronDir)
    ? packages
    : [
        ...packages,
        {
          name: electronPkg.name ?? 'electron',
          version: electronPkg.version ?? '',
          dir: resolvedElectronDir,
        },
      ]

  return all.toSorted(
    (a, b) =>
      compareCodePoint(a.name, b.name) || compareCodePoint(a.version, b.version) || compareCodePoint(a.dir, b.dir),
  )
}

/** `Cargo.lock` の各 `[[package]]` ブロックから `name@version` の集合を抽出する */
export const parseCargoLockPackages = (lockText: string): Set<string> => {
  const packages = new Set<string>()
  for (const block of lockText.split('[[package]]').slice(1)) {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1]
    const version = /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1]
    if (name !== undefined && version !== undefined) {
      packages.add(`${name}@${version}`)
    }
  }
  return packages
}

/** `cargo metadata --format-version 1 --no-deps` の JSON から workspace メンバーの直接本番依存（非 optional）を抽出する */
export const parseDirectWorkspaceRustDeps = (metadataJson: string): Set<string> => {
  const parsed = JSON.parse(metadataJson) as CargoMetadataNoDeps
  const workspaceIds = new Set(parsed[WORKSPACE_MEMBERS])
  const workspacePackages = parsed.packages.filter((pkg) => workspaceIds.has(pkg.id))
  const workspaceNames = new Set(workspacePackages.map((pkg) => pkg.name))
  const deps = new Set<string>()
  for (const pkg of workspacePackages) {
    for (const dep of pkg.dependencies) {
      if (dep.kind === null && !dep.optional && !workspaceNames.has(dep.name)) {
        deps.add(dep.name)
      }
    }
  }
  return deps
}

/** 現在のワークスペースの直接本番 Rust 依存名を取得する */
export const collectDirectWorkspaceRustDeps = (root: string): Set<string> => {
  const result = spawnSync('cargo', ['metadata', '--format-version', '1', '--no-deps'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) {
    throw new Error(`cargo metadata failed: ${result.stderr}`)
  }
  return parseDirectWorkspaceRustDeps(result.stdout)
}

interface LicenseCheckerEntry {
  readonly licenses?: string | readonly string[]
  readonly publisher?: string
  readonly repository?: string
  readonly licenseFile?: string
}

interface LicenseCheckerModule {
  init: (
    options: { readonly start: string; readonly direct: number },
    callback: (error: Error | null, packages: Readonly<Record<string, LicenseCheckerEntry>>) => void,
  ) => void
}

const runLicenseChecker = async (root: string, dirs: readonly string[]): Promise<RawNpmPackageRecord[]> => {
  const requireFromRoot = createRequire(join(root, 'package.json'))
  const checker = requireFromRoot('license-checker') as LicenseCheckerModule

  const chunks = await Promise.all(
    dirs.map(
      (dir) =>
        new Promise<RawNpmPackageRecord[]>((resolvePromise, rejectPromise) => {
          checker.init({ start: dir, direct: 0 }, (error, packages) => {
            if (error !== null) {
              rejectPromise(error)
              return
            }
            const items: RawNpmPackageRecord[] = Object.entries(packages).map(([key, info]) => ({
              key,
              ...(info.licenses !== undefined ? { licenses: info.licenses } : {}),
              ...(info.publisher !== undefined ? { publisher: info.publisher } : {}),
              ...(info.repository !== undefined ? { repository: info.repository } : {}),
              ...(info.licenseFile !== undefined ? { licenseFile: info.licenseFile } : {}),
            }))
            resolvePromise(items)
          })
        }),
    ),
  )
  return chunks.flat()
}

const runCargoAbout = (root: string): string => {
  const tempDir = mkdtempSync(join(tmpdir(), 'tepst-cargo-about-'))
  const outputPath = join(tempDir, 'about.json')
  try {
    const result = spawnSync(
      'cargo',
      [
        'about',
        'generate',
        '--format',
        'json',
        '--config',
        join(root, 'about.toml'),
        '--workspace',
        '--locked',
        '-o',
        outputPath,
      ],
      {
        cwd: root,
        encoding: 'utf8',
      },
    )
    if (result.status !== 0) {
      throw new Error(`cargo about generate failed: ${result.stderr}`)
    }
    return readFileSync(outputPath, 'utf8')
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

const extractAppInfo = (root: string, store: LicenseTextStore): AppLicenseInfo => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { readonly license: string }
  const licenseText = readFileSync(join(root, 'LICENSE'), 'utf8')
  const copyrightLine =
    normalizeLicenseText(licenseText)
      .split('\n')
      .find((line) => line.startsWith('Copyright ')) ?? 'Copyright (c) 2026 iwnevaf'
  return {
    name: 'Tepst',
    license: pkg.license,
    copyright: copyrightLine,
    licenseTextId: store.add(licenseText),
  }
}

const main = async (): Promise<void> => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const store = createLicenseTextStore()

  const app = extractAppInfo(root, store)
  const fonts = buildFontEntries(join(root, 'resources', 'fonts'), store)
  const rust = parseCargoAboutJson(runCargoAbout(root), store)
  const npmDirs = collectProdPackages(root).map((pkg) => pkg.dir)
  const rawNpm = await runLicenseChecker(root, npmDirs)
  const npm = normalizeNpmPackages(rawNpm, (path) => readFileSync(path, 'utf8'), store)

  const data: ThirdPartyLicenses = {
    app,
    fonts,
    rust,
    npm,
    licenseTexts: store.entries(),
  }

  const jsonPath = join(root, 'packages', 'app-core', 'src', 'licenses', 'third-party-licenses.json')
  mkdirSync(dirname(jsonPath), { recursive: true })
  writeFileSync(jsonPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  const prettierResult = spawnCommandSync('pnpm', ['exec', 'prettier', '--write', jsonPath], {
    cwd: root,
    stdio: 'inherit',
  })
  if (prettierResult.status !== 0) {
    throw new Error(`prettier failed with status ${String(prettierResult.status)}`)
  }

  const txtPath = join(root, 'resources', 'licenses', 'THIRD-PARTY-LICENSES.txt')
  mkdirSync(dirname(txtPath), { recursive: true })
  writeFileSync(txtPath, renderPlainTextNotice(data), 'utf8')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main()
}
