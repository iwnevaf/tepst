// 初版: Claude Code / claude-opus-5-5 / 2026-11-12 (#220)
// verify:local の範囲選択（--changed）と、範囲ごとのスクリプト（--scope）。docs/08_testing.md §5.3。
// 変更したファイルの一覧から、実行するステップと、cargo の crate・pnpm のパッケージの範囲を決める。
// 決める部分（planChanged）は純粋関数で、Git・cargo・pnpm から読む部分（loadWorkspace など）と分ける。
// 判定が不確かなときは、全部を実行する側に倒す（ADR-0010 D3）。

import { readFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

import { spawnCommandSync } from './spawn-command.ts'

/** Rust の crate（workspace のメンバー）。dir はリポジトリのルートからの `/` 区切りのパス */
export interface Crate {
  readonly name: string
  readonly dir: string
  /** workspace の中の、path で指す依存の crate 名 */
  readonly deps: readonly string[]
}

/** pnpm workspace のパッケージ。dir はリポジトリのルートからの `/` 区切りのパス */
export interface Package {
  readonly name: string
  readonly dir: string
  /** workspace の中の依存のパッケージ名（dependencies・devDependencies など） */
  readonly deps: readonly string[]
}

export interface Workspace {
  readonly crates: readonly Crate[]
  readonly packages: readonly Package[]
}

/**
 * Tauri 層（apps/tauri/src-tauri）の crate 名。Linux では GTK の開発ライブラリが要るので、workspace の
 * `clippy`・`test-rust` から外し、別の工程（`tauri`）で Windows 向けに検証する（07 §3.1。iwnevaf 決定 / 2026-11-12 / 会話、#222）
 */
export const TAURI_CRATE = 'tepst-tauri'

/** 範囲の名前。`pnpm verify:<名前>` のスクリプトに対応する（package.json） */
export type ScopeName = 'docs' | 'ts' | 'rust' | 'wasm' | 'full'

export const SCOPE_NAMES: readonly ScopeName[] = ['docs', 'ts', 'rust', 'wasm', 'full']

/** 軽い検証（docs）のステップ。どの範囲でも実行する（ADR-0010 D4・D9） */
const DOCS_STEPS = [
  'install',
  'fmt',
  'gen-types',
  'lint',
  'typos',
  'lychee',
  'commitlint',
  'gitleaks',
  'test-scripts',
] as const

/** 範囲ごとに実行するステップ。`full` は全部（undefined） */
export const SCOPE_STEPS: Readonly<Record<ScopeName, readonly string[] | undefined>> = {
  docs: DOCS_STEPS,
  ts: [...DOCS_STEPS, 'typecheck', 'test-ts', 'release-bundle'],
  rust: [...DOCS_STEPS, 'deny', 'machete', 'clippy', 'test-rust', 'tauri'],
  wasm: [...DOCS_STEPS, 'wasm-check', 'contract'],
  full: undefined,
}

/** 範囲の説明（--help と要約に出す）。軽い・重いは ADR-0010 D9 */
export const SCOPE_LABELS: Readonly<Record<ScopeName, string>> = {
  docs: '軽い検証: 書式・lint・typos・リンク・コミット・秘密情報・scripts のテスト',
  ts: '軽い検証: docs ＋ 全パッケージの typecheck・Vitest・本番ビルドの検査（release-bundle）',
  rust: '重い検証: docs ＋ workspace の clippy・cargo test（Tauri 層を除く）・deny・machete・Tauri 層の Windows 向けの検証',
  wasm: '重い検証: docs ＋ wasm-check・contract',
  full: '重い検証: 全部（フェーズの区切りとリリース前は必須）',
}

/** 範囲選択の結果 */
export interface Plan {
  /** 全部を実行するか */
  readonly isFull: boolean
  /** 全部を実行する理由（ファイルと条件） */
  readonly fullReasons: readonly string[]
  /** 実行するステップと、その理由 */
  readonly run: ReadonlyMap<string, string>
  /** cargo の対象（変更した crate とそれに依存する crate。Tauri 層は除く）。full のときは使わない */
  readonly crates: readonly string[]
  /** pnpm の対象（変更したパッケージとそれに依存するパッケージ）。full のときは使わない */
  readonly packages: readonly string[]
  /** この変更に相当する範囲の名前（要約に出す。full を除いて、必要な範囲を並べる） */
  readonly scopes: readonly ScopeName[]
  /** 変更したファイルが 1 つも無いか（`main` で実行したときなど。全部の検証は --full） */
  readonly isEmpty: boolean
  /**
   * 全部を実行する変更（isFull）でも、PR では実行せず、`main` の全部の検証（`pnpm verify:full`）に回すステップと、その理由。
   * isRequired はこれを除く（#435。docs/08_testing.md §5.3）
   */
  readonly deferred?: ReadonlyMap<string, string>
}

/**
 * PR では、全部を実行する変更でも条件に当たらなければ実行せず、`main` でまとめて実行するステップ（#435）。
 * contract はエンジンの境界（isContractBoundary）の変更、e2e-electron は E2E のテスト・設定の変更のときだけ PR で実行する。
 */
export const MAIN_ONLY_STEPS: readonly string[] = ['contract', 'e2e-electron', 'privacy']

/**
 * privacy（公開ツリーの秘匿情報の検査。ADR-0013 の D7）を PR で実行しない理由。公開前の整理（#561・#565）が済むまでは
 * 今の main でも落ちるので、PR では常に main に回す。PR で確かめたいときは `pnpm check:privacy` を単独で実行する（#562）
 */
const PRIVACY_DEFERRED = '公開ツリーの検査は main の全部の検証で行う。単独では pnpm check:privacy'

/**
 * contract を PR で実行する変更: エンジン API の形を決める tepst-model、バインディング（napi・wasm と、その TS 側）、
 * napi がファイル・フォントの I/O に使う tepst-native、packages/platform の型、契約テストが共有する fixtures・スキーマ、
 * 契約テストそのもの（#435）
 */
export const isContractBoundary = (f: string): boolean =>
  !isProse(f) &&
  (f.startsWith('crates/tepst-model/') ||
    f.startsWith('crates/tepst-napi/') ||
    f.startsWith('crates/tepst-native/') ||
    f.startsWith('crates/tepst-wasm/') ||
    f.startsWith('crates/tepst-render/tests/') ||
    f.startsWith('packages/platform/') ||
    f.startsWith('apps/electron/') ||
    f.startsWith('apps/web/') ||
    f.startsWith('fixtures/') ||
    f.startsWith('schemas/'))

/**
 * release-bundle（`pnpm check:release-bundle`。本番ビルドに開発版だけの項目が入らないことの検査。04 §5.5）を実行する変更（#327）:
 * 開発版だけの項目の一覧と型（`dev-placeholders.ts`・`placeholder-action.ts`）、それを取り除く前提の `app-core` の
 * package.json（`sideEffects`・`exports`）、`apps/*` の Vite の設定と入口（`main.ts`）、ビルド時の定数（`scripts/dev-build.ts`）、
 * 検査のスクリプト自体、import を止める ESLint の設定（`eslint.config.*` の `DEV_PLACEHOLDERS`）。
 * 限界: 一覧の取り込み方に関わるファイルだけを見る。他のファイル（メニュー・文言の表など）に目印の文字列 `dev.placeholder.` を
 * 書いた変更では実行しない（文言の表は i18n.test.ts が見る。それ以外は main の全部の検証で分かる。#531 のレビュー nit 2）
 */
export const isReleaseBundleInput = (f: string): boolean =>
  f === 'packages/app-core/src/dev-placeholders.ts' ||
  f === 'packages/app-core/src/placeholder-action.ts' ||
  f === 'packages/app-core/package.json' ||
  /^apps\/[^/]+\/vite\.config\.[^/]+$/.test(f) ||
  /^apps\/[^/]+\/electron\.vite\.config\.[^/]+$/.test(f) ||
  /^apps\/[^/]+\/src\/main\.ts$/.test(f) ||
  f === 'apps/electron/src/renderer/main.ts' ||
  f === 'scripts/dev-build.ts' ||
  f === 'scripts/verify-release-bundle.ts' ||
  /^eslint\.config\.[^/]+$/.test(f)

/** 常に実行するステップ（D4 の軽い工程。gen-types・lint・test-scripts も軽いので常に実行する） */
const ALWAYS: readonly [string, string][] = [
  ['install', '常に実行'],
  ['fmt', '常に実行（軽い工程）'],
  ['gen-types', '常に実行（lint の型情報に要る）'],
  ['lint', '常に実行（軽い工程）'],
  ['typos', '常に実行（軽い工程）'],
  ['commitlint', '常に実行（軽い工程）'],
  ['gitleaks', '常に実行（軽い工程）'],
  ['test-scripts', '常に実行（軽い工程）'],
]

/** 全部を実行する変更（ADR-0010 D3）。[判定, 理由] */
const FULL_RULES: readonly [(file: string) => boolean, string][] = [
  [(f) => f.startsWith('crates/tepst-model/'), 'tepst-model（gen:types を経て TS にも波及する）'],
  [(f) => f.startsWith('schemas/'), 'スキーマ'],
  [(f) => f.startsWith('fixtures/'), 'fixtures（Rust・TS・contract のテストが共有する）'],
  [(f) => f === 'Cargo.lock' || f === 'pnpm-lock.yaml', 'ロックファイル'],
  [(f) => ['rust-toolchain', 'rust-toolchain.toml', '.nvmrc', '.node-version', '.npmrc'].includes(f), 'ツールチェーン'],
  [(f) => f === 'package.json', 'ルートの package.json（packageManager・engines・scripts）'],
  [(f) => f === 'pnpm-workspace.yaml', 'pnpm workspace の構成'],
  [(f) => f === 'Cargo.toml', 'ルートの Cargo.toml（workspace のメンバー・lint・依存の版）'],
  [(f) => f.startsWith('.cargo/') || f === 'clippy.toml' || f === 'rustfmt.toml', 'cargo・clippy の設定'],
  [(f) => /^scripts\/verify-[^/]*\.ts$/.test(f), '検証のスクリプト自体'],
  [(f) => f.startsWith('resources/'), '同梱のリソース（フォントなど）'],
]

/** すべての TS パッケージに関わる、ルートの設定 */
const isRootTsConfig = (f: string): boolean =>
  /^tsconfig[^/]*\.json$/.test(f) || /^vitest[^/]*\.(ts|js|mjs|mts)$/.test(f) || /^eslint\.config\.[^/]+$/.test(f)

/**
 * ステップに影響しない（常に実行する軽い工程だけで足りる）ファイル。
 * `lint` は常に実行するので、lint の設定（ESLint・Prettier・textlint・markdownlint・knip・typos・commitlint）もここに入る。
 */
const isLightOnly = (f: string): boolean =>
  f.endsWith('.md') ||
  f.startsWith('docs/') ||
  f.startsWith('.github/') ||
  f.startsWith('.vscode/') ||
  f.startsWith('prototypes/') ||
  // 公開の設定（許可リスト・NG ワード）と公開リポジトリだけで使うファイル（ADR-0013 の D3・D7）
  f.startsWith('private/') ||
  f.startsWith('publish/') ||
  // verify-*.ts 以外の scripts（test-scripts と lint は常に実行する）。scripts/dev-build.ts は、これに加えて release-bundle も実行する（isReleaseBundleInput。#327）
  f.startsWith('scripts/') ||
  /^(\.prettierrc[^/]*|\.prettierignore|\.textlintrc[^/]*|\.textlintignore|\.markdownlint[^/]*|knip\.[^/]+|[._]?typos\.toml|commitlint\.config\.[^/]+|\.commitlintrc[^/]*|\.lycheeignore|lefthook\.ya?ml|\.gitignore|\.gitattributes|\.editorconfig|LICENSE[^/]*|renovate\.json5?|lychee\.toml|deny\.toml|about\.toml)$/.test(
    f,
  )

/**
 * 説明の Markdown（`fixtures/` の外の `*.md`）か。コードではないので、全部を実行する条件から外す。
 * 検証した後にこれだけを変えたときは、検証をやり直さなくてよい（ADR-0010 D2。verify:check が使う。08 §5.6）。
 * コードが読む `.md`（`include_str!` の doctest・`?raw` の import など）は説明ではない。そうした `.md` を入れるときは、
 * ここで除き、FULL_RULES か crate・パッケージの対象に入れる（08 §5.3）。
 */
export const isProse = (file: string): boolean => file.endsWith('.md') && !file.startsWith('fixtures/')

/** dir の中のファイルか（dir 自体と、その下） */
const isUnder = (file: string, dir: string): boolean => dir === '' || file === dir || file.startsWith(`${dir}/`)

/** ファイルを含む最も深いディレクトリの要素（入れ子の crate・パッケージのため） */
const owner = <T extends { readonly dir: string }>(file: string, items: readonly T[]): T | undefined => {
  let best: T | undefined
  for (const item of items) {
    if (item.dir !== '' && isUnder(file, item.dir) && (best === undefined || item.dir.length > best.dir.length)) {
      best = item
    }
  }
  return best
}

/** 変更した要素と、それに（推移的に）依存する要素の名前。名前の順に並べる */
export const withDependents = (
  changed: ReadonlySet<string>,
  items: readonly { readonly name: string; readonly deps: readonly string[] }[],
): readonly string[] => {
  const dependents = new Map<string, string[]>()
  for (const item of items) {
    for (const dep of item.deps) {
      dependents.set(dep, [...(dependents.get(dep) ?? []), item.name])
    }
  }
  const result = new Set<string>()
  const stack = [...changed]
  while (stack.length > 0) {
    const name = stack.pop()
    if (name === undefined || result.has(name)) {
      continue
    }
    result.add(name)
    stack.push(...(dependents.get(name) ?? []))
  }
  return [...result].toSorted()
}

/**
 * 変更したファイルから、実行するステップと範囲を決める（docs/08_testing.md §5.3 の表）。
 * どの規則にも当たらないファイルは、判定できないので全部を実行する。
 */
export const planChanged = (files: readonly string[], workspace: Workspace): Plan => {
  const fullReasons: string[] = []
  const changedCrates = new Set<string>()
  const changedPackages = new Set<string>()
  let isAllPackages = false
  let hasMarkdown = false
  let hasCargoManifest = false
  let isEngineBoundary = false
  let hasE2eChanges = false
  let hasContractChanges = false
  let hasReleaseBundleChanges = false
  // 範囲を判定できないファイルがあれば、main に回さない（不確かなら全部。ADR-0010 D3）
  let hasUnknown = false
  for (const file of files) {
    if (isContractBoundary(file)) {
      hasContractChanges = true
    }
    if (isReleaseBundleInput(file)) {
      hasReleaseBundleChanges = true
    }
    // 説明の Markdown（README など）は、コードではないので全部を実行する条件から外す。fixtures/ の中は除く
    const rule = isProse(file) ? undefined : FULL_RULES.find(([match]) => match(file))
    if (rule !== undefined) {
      fullReasons.push(`${file}（${rule[1]}）`)
      continue
    }
    if (file.endsWith('.md')) {
      hasMarkdown = true
    }
    if (file.startsWith('e2e/') && !isProse(file)) {
      hasE2eChanges = true
      continue
    }
    // lychee の設定と除外の設定も、lychee の入力（lychee は条件つきの工程なので、常に実行する工程では足りない）
    if (file === 'lychee.toml' || file === '.lycheeignore') {
      hasMarkdown = true
    }
    if (file.endsWith('/Cargo.toml') || file === 'deny.toml') {
      hasCargoManifest = true
    }
    if (isRootTsConfig(file)) {
      isAllPackages = true
      continue
    }
    const crate = owner(file, workspace.crates)
    const pkg = owner(file, workspace.packages)
    if (crate !== undefined && !file.endsWith('.md')) {
      changedCrates.add(crate.name)
    }
    if (pkg !== undefined && !file.endsWith('.md')) {
      changedPackages.add(pkg.name)
    }
    // wasm-check: tepst-* の crate・packages/platform・バインディング（ADR-0010 D4。contract は isContractBoundary。#435）。
    // バインディングの TS 側（Electron の napi の読み込み・Web の Worker）と Tauri 層も含める
    if (
      !file.endsWith('.md') &&
      (file.startsWith('crates/') ||
        file.startsWith('packages/platform/') ||
        file.startsWith('apps/electron/') ||
        file.startsWith('apps/web/') ||
        file.startsWith('apps/tauri/src-tauri/'))
    ) {
      isEngineBoundary = true
    }
    if (crate === undefined && pkg === undefined && !isLightOnly(file)) {
      fullReasons.push(`${file}（範囲を判定できないファイル）`)
      hasUnknown = true
    }
  }

  // Tauri 層は clippy・test-rust の対象から外し、別の工程（tauri）で検証する（TAURI_CRATE）
  const affectedCrates = withDependents(changedCrates, workspace.crates)
  const isTauri = affectedCrates.includes(TAURI_CRATE)
  const crates = affectedCrates.filter((name) => name !== TAURI_CRATE)
  const packages = isAllPackages
    ? workspace.packages.map((p) => p.name).toSorted()
    : withDependents(changedPackages, workspace.packages)
  const isFull = fullReasons.length > 0
  const run = new Map<string, string>(ALWAYS)
  const deferred = new Map<string, string>()
  if (isFull) {
    // 全部を実行する変更でも、contract・e2e-electron は条件に当たらなければ main に回す（#435）。
    // 範囲を判定できないファイルがあるときは回さない
    if (!hasContractChanges && !hasUnknown) {
      deferred.set(
        'contract',
        'エンジンの境界（tepst-model・バインディング・packages/platform・fixtures・スキーマ）の変更が無い',
      )
    }
    if (!hasE2eChanges && !hasUnknown) {
      deferred.set('e2e-electron', 'E2E のテスト・設定の変更が無い')
    }
    deferred.set('privacy', PRIVACY_DEFERRED)
    return { isFull, fullReasons, run, crates, packages, scopes: ['full'], isEmpty: false, deferred }
  }
  if (hasCargoManifest) {
    run.set('deny', 'Cargo.toml / deny.toml の変更')
    run.set('machete', 'Cargo.toml の変更')
  }
  if (hasMarkdown) {
    run.set('lychee', '*.md・lychee の設定の変更')
  }
  if (hasE2eChanges) {
    run.set('e2e-electron', 'E2E のテストまたは設定の変更')
  }
  if (crates.length > 0) {
    run.set('clippy', `crate の変更（${crates.join('・')}）`)
    run.set('test-rust', `crate の変更（${crates.join('・')}）`)
  }
  if (isTauri) {
    run.set('tauri', `Tauri 層か、それが依存する crate の変更（${TAURI_CRATE}）`)
  }
  if (isEngineBoundary) {
    run.set('wasm-check', 'tepst-*・packages/platform・バインディングの変更')
  }
  if (isEngineBoundary && !hasContractChanges) {
    // #435 より前は PR で実行していた変更（tepst-convert・tepst-render の中身・Tauri 層など）。main に回したことが要約で分かるようにする
    deferred.set('contract', 'エンジンの境界ではない crate・Tauri 層の変更（tepst-convert・tepst-render の中身など）')
  }
  deferred.set('privacy', PRIVACY_DEFERRED)
  if (hasContractChanges) {
    run.set('contract', 'tepst-model・バインディング・packages/platform・fixtures・スキーマの変更')
  }
  if (packages.length > 0) {
    const why = isAllPackages
      ? 'ルートの TS の設定の変更（全パッケージ）'
      : `パッケージの変更（${packages.join('・')}）`
    run.set('typecheck', why)
    run.set('test-ts', why)
  }
  if (hasReleaseBundleChanges) {
    run.set('release-bundle', '開発版と本番版の分け方（dev-placeholders・Vite の設定と入口・dev-build など）の変更')
  }
  const scopes: ScopeName[] = ['docs']
  // release-bundle は verify:ts の範囲（scripts/dev-build.ts だけの変更でも ts にする）
  if (packages.length > 0 || hasReleaseBundleChanges) {
    scopes.push('ts')
  }
  // deny.toml だけの変更などで crate が無いときは、clippy・test-rust・tauri を実行しないので rust にしない（要約を過大に見せない）
  if (crates.length > 0 || isTauri) {
    scopes.push('rust')
  }
  if (isEngineBoundary || hasContractChanges) {
    scopes.push('wasm')
  }
  return { isFull, fullReasons, run, crates, packages, scopes, isEmpty: files.length === 0, deferred }
}

/** 全部を実行する計画（--full、または範囲を判定できなかったとき） */
export const fullPlan = (reason: string): Plan => ({
  isFull: true,
  fullReasons: [reason],
  run: new Map(ALWAYS),
  crates: [],
  packages: [],
  scopes: ['full'],
  isEmpty: false,
})

/** 計画で、ステップを実行するか。full なら、main に回すもの（deferred）を除いて全部 */
export const isRequired = (plan: Plan, step: string): boolean =>
  (plan.isFull && plan.deferred?.has(step) !== true) || plan.run.has(step)

/** cargo metadata の出力のキー（snake_case なので、命名規約の外の名前として定数にする） */
const MANIFEST_PATH = 'manifest_path'

const toPosix = (path: string): string => path.split(sep).join('/')

/** `cargo metadata --no-deps` の出力から crate を読む */
export const parseCargoMetadata = (json: string, root: string): readonly Crate[] => {
  const data = JSON.parse(json) as { packages: Record<string, unknown>[] }
  const entries = data.packages.map((p) => ({
    name: String(p.name),
    manifest: String(p[MANIFEST_PATH]),
    deps: (p.dependencies as { name: string; path?: string }[]).filter((d) => d.path !== undefined).map((d) => d.name),
  }))
  const names = new Set(entries.map((e) => e.name))
  return entries.map((e) => ({
    name: e.name,
    dir: toPosix(relative(root, join(e.manifest, '..'))),
    deps: [...new Set(e.deps.filter((d) => names.has(d)))],
  }))
}

/** workspace のパッケージの package.json から、workspace の中の依存を読む */
export const parsePackageDeps = (manifest: unknown, names: ReadonlySet<string>): readonly string[] => {
  if (typeof manifest !== 'object' || manifest === null) {
    return []
  }
  const record = manifest as Record<string, unknown>
  const deps = new Set<string>()
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const value = record[field]
    if (typeof value === 'object' && value !== null) {
      for (const name of Object.keys(value)) {
        if (names.has(name)) {
          deps.add(name)
        }
      }
    }
  }
  return [...deps]
}

const capture = (command: string, args: readonly string[], cwd?: string): string | undefined => {
  // Windows の pnpm は .cmd なので、spawnCommandSync が引用して cmd.exe 経由で起動する（DEP0190 を避ける）
  const result = spawnCommandSync(command, args, {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  })
  return result.status === 0 ? result.stdout : undefined
}

/** cargo と pnpm から workspace を読む。読めなければ undefined（全部を実行する側に倒す） */
export const loadWorkspace = (root: string): Workspace | undefined => {
  const metadata = capture('cargo', ['metadata', '--format-version', '1', '--no-deps'])
  const list = capture('pnpm', ['ls', '-r', '--depth', '-1', '--json'])
  if (metadata === undefined || list === undefined) {
    return undefined
  }
  try {
    const crates = parseCargoMetadata(metadata, root)
    const entries = (JSON.parse(list) as { name?: string; path: string }[]).filter(
      (e) => e.name !== undefined && isAbsolute(e.path) && toPosix(relative(root, e.path)) !== '',
    )
    const names = new Set(entries.map((e) => e.name ?? ''))
    const packages = entries.map((e) => ({
      name: e.name ?? '',
      dir: toPosix(relative(root, e.path)),
      deps: parsePackageDeps(JSON.parse(readFileSync(join(e.path, 'package.json'), 'utf8')), names),
    }))
    return { crates, packages }
  } catch {
    return undefined
  }
}

/**
 * 変更したファイルの一覧: 基準から HEAD までのコミット、まだコミットしていない変更（ステージ済みとそうでないもの）、
 * Git が追跡していない新しいファイル。未コミットの変更も含めるのは、多めに実行する側に倒すためである。
 * リネーム・移動は、移動元と移動先の両方を入れる（`--no-renames`。移動元の規則をすり抜けないため）。
 * ファイル名は NUL 区切り（`-z`）で読む。非 ASCII のファイル名が引用符と 8 進数に変わらないようにするためである。
 * cwd はリポジトリの中のディレクトリ（既定は現在のディレクトリ）。Git が失敗したら undefined。
 */
export const changedFiles = (base: string, cwd?: string): readonly string[] | undefined => {
  const committed = capture('git', ['diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`], cwd)
  const uncommitted = capture('git', ['diff', '--name-only', '--no-renames', '-z', 'HEAD'], cwd)
  const untracked = capture('git', ['ls-files', '--others', '--exclude-standard', '-z'], cwd)
  if (committed === undefined || uncommitted === undefined || untracked === undefined) {
    return undefined
  }
  const files = [committed, uncommitted, untracked].flatMap((text) => text.split('\0')).filter((f) => f !== '')
  return [...new Set(files)].toSorted()
}
