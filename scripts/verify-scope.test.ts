// 初版: Claude Code / claude-opus-5-5 / 2026-11-12 (#220)
// scripts/verify-scope.ts（範囲選択）のテスト。`pnpm test:scripts`（node:test）で実行する。
// 変更したファイルの一覧から、実行するステップが決まる対応（docs/08_testing.md §5.3 の表）を固定する。

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  changedFiles,
  fullPlan,
  isContractBoundary,
  isReleaseBundleInput,
  isRequired,
  MAIN_ONLY_STEPS,
  loadWorkspace,
  parseCargoMetadata,
  parsePackageDeps,
  planChanged,
  SCOPE_NAMES,
  SCOPE_STEPS,
  withDependents,
  type Crate,
  type Package,
  type Plan,
  type Workspace,
} from './verify-scope.ts'

// 実際のリポジトリと同じ形の workspace（2026-11-12 の main）
const crates: Crate[] = [
  { name: 'tepst-model', dir: 'crates/tepst-model', deps: [] },
  { name: 'tepst-convert', dir: 'crates/tepst-convert', deps: ['tepst-model'] },
  { name: 'tepst-render', dir: 'crates/tepst-render', deps: ['tepst-convert', 'tepst-model'] },
  { name: 'tepst-native', dir: 'crates/tepst-native', deps: ['tepst-model', 'tepst-render'] },
  { name: 'tepst-napi', dir: 'crates/tepst-napi', deps: ['tepst-model', 'tepst-native', 'tepst-render'] },
  { name: 'tepst-wasm', dir: 'crates/tepst-wasm', deps: ['tepst-model', 'tepst-render'] },
  { name: 'tepst-tauri', dir: 'apps/tauri/src-tauri', deps: ['tepst-model', 'tepst-native', 'tepst-render'] },
]
const packages: Package[] = [
  { name: '@tepst/platform', dir: 'packages/platform', deps: [] },
  { name: '@tepst/editor-core', dir: 'packages/editor-core', deps: ['@tepst/platform'] },
  { name: '@tepst/app-core', dir: 'packages/app-core', deps: ['@tepst/editor-core', '@tepst/platform'] },
  { name: '@tepst/ui', dir: 'packages/ui', deps: [] },
  { name: '@tepst/app', dir: 'packages/app', deps: ['@tepst/app-core', '@tepst/ui'] },
  { name: '@tepst/app-web', dir: 'apps/web', deps: ['@tepst/app', '@tepst/app-core', '@tepst/platform'] },
  { name: '@tepst/app-electron', dir: 'apps/electron', deps: ['@tepst/app', '@tepst/app-core', '@tepst/platform'] },
  { name: '@tepst/app-tauri', dir: 'apps/tauri', deps: ['@tepst/app', '@tepst/app-core', '@tepst/platform'] },
]
const workspace: Workspace = { crates, packages }

const ALWAYS = ['commitlint', 'fmt', 'gen-types', 'gitleaks', 'install', 'lint', 'test-scripts', 'typos']
const steps = (plan: Plan): string[] => [...plan.run.keys()].toSorted()
const plan = (...files: string[]): Plan => planChanged(files, workspace)

void test('docs だけの変更: 軽い工程と lychee だけ。範囲は docs', () => {
  const result = plan('docs/08_testing.md', 'LICENSE')
  assert.equal(result.isFull, false)
  assert.deepEqual(steps(result), [...ALWAYS, 'lychee'].toSorted())
  assert.deepEqual(result.scopes, ['docs'])
  assert.deepEqual(result.crates, [])
  assert.deepEqual(result.packages, [])
})

void test('crate の中の README（*.md）だけ: crate のテストは実行しない', () => {
  const result = plan('crates/tepst-convert/README.md', 'crates/tepst-model/README.md')
  assert.equal(result.isFull, false)
  assert.deepEqual(steps(result), [...ALWAYS, 'lychee'].toSorted())
})

void test('変更が無い: 常に実行する工程だけ', () => {
  assert.deepEqual(steps(plan()), ALWAYS)
})

void test('E2E のコードと設定の変更: Electron の E2E を実行する', () => {
  assert.deepEqual(steps(plan('e2e/electron/export-pdf.spec.ts')), [...ALWAYS, 'e2e-electron'].toSorted())
  assert.deepEqual(steps(plan('e2e/playwright.config.ts')), [...ALWAYS, 'e2e-electron'].toSorted())
  assert.deepEqual(steps(plan('e2e/README.md')), [...ALWAYS, 'lychee'].toSorted())
})

void test('tepst-model の変更は全部（gen:types を経て TS に波及する）', () => {
  const result = plan('crates/tepst-model/src/lib.rs')
  assert.equal(result.isFull, true)
  assert.match(result.fullReasons.join(), /tepst-model（gen:types を経て TS にも波及する）/)
  assert.deepEqual(result.scopes, ['full'])
  assert.equal(isRequired(result, 'contract'), true)
  assert.equal(isRequired(result, 'test-ts'), true)
  // E2E は、E2E のテスト・設定を変えていないので main に回す（#435）
  assert.equal(isRequired(result, 'e2e-electron'), false)
  assert.match(result.deferred?.get('e2e-electron') ?? '', /E2E のテスト・設定の変更が無い/)
})

void test('main に回す（#435）: 全部を実行する変更でも、contract・e2e-electron は条件に当たるときだけ PR で実行する', () => {
  // ロックファイルだけの変更: 全部を実行するが、contract・e2e-electron は main に回す
  const lock = plan('Cargo.lock')
  assert.equal(lock.isFull, true)
  for (const name of ['clippy', 'test-rust', 'tauri', 'wasm-check', 'typecheck', 'test-ts', 'deny', 'machete']) {
    assert.equal(isRequired(lock, name), true, name)
  }
  assert.equal(isRequired(lock, 'contract'), false)
  assert.equal(isRequired(lock, 'e2e-electron'), false)
  assert.deepEqual([...(lock.deferred?.keys() ?? [])].toSorted(), [...MAIN_ONLY_STEPS].toSorted())
  // 境界の変更や E2E の変更が一緒なら、PR で実行する
  const both = plan('Cargo.lock', 'crates/tepst-napi/src/lib.rs', 'e2e/playwright.config.ts')
  assert.equal(isRequired(both, 'contract'), true)
  assert.equal(isRequired(both, 'e2e-electron'), true)
  for (const file of ['fixtures/a.json', 'schemas/document.schema.json', 'packages/platform/src/index.ts']) {
    assert.equal(isRequired(plan('Cargo.lock', file), 'contract'), true, file)
  }
  // 説明の Markdown は境界の変更にしない
  assert.equal(isContractBoundary('crates/tepst-napi/README.md'), false)
  // 範囲選択で全部を実行しない変更（render の中身）では、contract は実行しない
  assert.equal(isRequired(plan('crates/tepst-render/src/lib.rs'), 'contract'), false)
  assert.equal(isRequired(plan('crates/tepst-render/tests/contract.rs'), 'contract'), true)
})

void test('全部を実行する変更: スキーマ・fixtures（*.md も）・ロックファイル・ツールチェーン・検証のスクリプト', () => {
  for (const file of [
    'schemas/document.schema.json',
    'fixtures/basic/doc.json',
    'fixtures/README.md',
    'Cargo.lock',
    'pnpm-lock.yaml',
    'rust-toolchain.toml',
    '.nvmrc',
    'package.json',
    'pnpm-workspace.yaml',
    'Cargo.toml',
    '.cargo/config.toml',
    'scripts/verify-local.ts',
    'scripts/verify-scope.ts',
    'resources/fonts/OFL.txt',
  ]) {
    assert.equal(plan(file).isFull, true, file)
  }
})

void test('判定できないファイルは全部（多めに実行する側に倒す）', () => {
  const result = plan('docs/a.md', 'some-new-tool.config.json')
  assert.equal(result.isFull, true)
  assert.match(result.fullReasons.join(), /some-new-tool\.config\.json（範囲を判定できないファイル）/)
})

void test('tepst-convert の変更: 依存する crate まで clippy・test-rust の範囲に入る。Tauri 層は tauri の工程。wasm-check も実行する。contract は main に回す（#435）', () => {
  const result = plan('crates/tepst-convert/src/lib.rs')
  assert.equal(result.isFull, false)
  // tepst-tauri も依存するが、clippy・test-rust の -p からは外し、tauri の工程で検証する（#222）
  assert.deepEqual(result.crates, ['tepst-convert', 'tepst-napi', 'tepst-native', 'tepst-render', 'tepst-wasm'])
  assert.deepEqual(steps(result), [...ALWAYS, 'clippy', 'tauri', 'test-rust', 'wasm-check'].toSorted())
  assert.deepEqual(result.scopes, ['docs', 'rust', 'wasm'])
  // TS のパッケージは変わっていない
  assert.deepEqual(result.packages, [])
})

void test('バインディング（tepst-napi）の変更: 依存する crate は自分だけ。contract を実行する', () => {
  const result = plan('crates/tepst-napi/src/lib.rs')
  assert.deepEqual(result.crates, ['tepst-napi'])
  assert.ok(result.run.has('contract') && result.run.has('wasm-check'))
})

void test('crate の Cargo.toml の変更: deny・machete も実行する', () => {
  const result = plan('crates/tepst-render/Cargo.toml')
  assert.ok(result.run.has('deny') && result.run.has('machete'))
  assert.ok(result.crates.includes('tepst-render'))
})

void test('Tauri 層（Rust）の変更: tauri の工程と、同じディレクトリの TS パッケージ app-tauri。clippy・test-rust は実行しない', () => {
  const result = plan('apps/tauri/src-tauri/src/main.rs')
  // Tauri 層は clippy・test-rust の対象に入れない（Linux では GTK が要る。#222）
  assert.deepEqual(result.crates, [])
  assert.ok(result.run.has('tauri'))
  assert.ok(!result.run.has('clippy') && !result.run.has('test-rust'))
  assert.deepEqual(result.packages, ['@tepst/app-tauri'])
  // Tauri 層は契約テスト（napi・wasm）の対象ではないので、contract は main に回す（#435）
  assert.ok(!result.run.has('contract') && result.run.has('wasm-check'))
  assert.deepEqual(result.scopes, ['docs', 'ts', 'rust', 'wasm'])
})

void test('Tauri 層の設定（tauri.conf.json・capabilities）の変更も tauri の工程', () => {
  for (const file of ['apps/tauri/src-tauri/tauri.conf.json', 'apps/tauri/src-tauri/capabilities/default.json']) {
    assert.ok(plan(file).run.has('tauri'), file)
  }
})

void test('Tauri 層の TS だけの変更: tauri の工程は実行しない', () => {
  const result = plan('apps/tauri/src/main.ts')
  assert.equal(result.run.has('tauri'), false)
  assert.deepEqual(result.packages, ['@tepst/app-tauri'])
})

void test('Tauri 層が依存しない crate の変更: tauri の工程は実行しない', () => {
  assert.equal(plan('crates/tepst-napi/src/lib.rs').run.has('tauri'), false)
})

void test('packages/platform の変更: 依存するパッケージまで typecheck・test-ts。contract・wasm-check も実行する', () => {
  const result = plan('packages/platform/src/engine.ts')
  assert.deepEqual(result.packages, [
    '@tepst/app',
    '@tepst/app-core',
    '@tepst/app-electron',
    '@tepst/app-tauri',
    '@tepst/app-web',
    '@tepst/editor-core',
    '@tepst/platform',
  ])
  assert.deepEqual(steps(result), [...ALWAYS, 'contract', 'test-ts', 'typecheck', 'wasm-check'].toSorted())
  assert.deepEqual(result.crates, [])
  assert.deepEqual(result.scopes, ['docs', 'ts', 'wasm'])
})

void test('UI（packages/ui）だけの変更: TS の範囲だけ。Rust・contract は実行しない', () => {
  const result = plan('packages/ui/src/Button.vue')
  assert.deepEqual(result.packages, [
    '@tepst/app',
    '@tepst/app-electron',
    '@tepst/app-tauri',
    '@tepst/app-web',
    '@tepst/ui',
  ])
  assert.deepEqual(steps(result), [...ALWAYS, 'test-ts', 'typecheck'].toSorted())
  assert.deepEqual(result.scopes, ['docs', 'ts'])
})

void test('ルートの TS の設定（tsconfig.base.json）: 全パッケージの typecheck・test-ts', () => {
  const result = plan('tsconfig.base.json')
  assert.equal(result.isFull, false)
  assert.deepEqual(result.packages, packages.map((p) => p.name).toSorted())
})

void test('lint の設定・scripts（verify-*.ts 以外）: 常に実行する工程だけで足りる', () => {
  for (const file of [
    '.prettierrc',
    'knip.json',
    'lefthook.yml',
    'about.toml',
    'scripts/gen-licenses.ts',
    '.github/pull_request_template.md',
  ]) {
    const result = plan(file)
    assert.equal(result.isFull, false, file)
    assert.equal(result.crates.length + result.packages.length, 0, file)
  }
  assert.ok(plan('lychee.toml').run.has('lychee'))
  assert.ok(plan('.lycheeignore').run.has('lychee'))
  assert.ok(plan('deny.toml').run.has('deny'))
})

void test('deny.toml だけの変更: deny・machete は実行するが、clippy・test-rust は実行しないので、範囲は rust にしない', () => {
  const result = plan('deny.toml')
  assert.ok(result.run.has('deny') && result.run.has('machete'))
  assert.ok(!result.run.has('clippy') && !result.run.has('test-rust'))
  assert.deepEqual(result.scopes, ['docs'])
  // crate の Cargo.toml なら crate があるので rust
  assert.deepEqual(plan('crates/tepst-native/Cargo.toml').scopes, ['docs', 'rust', 'wasm'])
})

void test('組み合わせ: crate と UI と docs を同時に変えると、それぞれの範囲を足し合わせる', () => {
  const result = plan('docs/a.md', 'packages/ui/src/a.ts', 'crates/tepst-wasm/src/lib.rs')
  assert.deepEqual(result.crates, ['tepst-wasm'])
  assert.ok(result.packages.includes('@tepst/ui'))
  assert.deepEqual(result.scopes, ['docs', 'ts', 'rust', 'wasm'])
  assert.ok(result.run.has('lychee'))
})

void test('release-bundle（#327）: 開発版と本番版の分け方に関わるファイルの変更で実行し、範囲は ts に入る', () => {
  for (const file of [
    'packages/app-core/src/dev-placeholders.ts',
    'packages/app-core/src/placeholder-action.ts',
    'packages/app-core/package.json',
    'apps/tauri/vite.config.ts',
    'apps/web/vite.config.ts',
    'apps/electron/electron.vite.config.ts',
    'apps/tauri/src/main.ts',
    'apps/web/src/main.ts',
    'apps/electron/src/renderer/main.ts',
    'scripts/dev-build.ts',
    'eslint.config.js',
    // 設定を .ts・.mjs に移しても漏れない（#531 のレビュー nit 1）
    'eslint.config.ts',
    'eslint.config.mjs',
  ]) {
    assert.equal(isReleaseBundleInput(file), true, file)
    const result = plan(file)
    assert.equal(result.isFull, false, file)
    assert.ok(result.run.has('release-bundle'), file)
    assert.ok(result.scopes.includes('ts'), file)
  }
  // scripts/dev-build.ts は TS のパッケージに属さないが、release-bundle のために範囲は ts（verify:docs では足りない）
  const devBuild = plan('scripts/dev-build.ts')
  assert.deepEqual(steps(devBuild), [...ALWAYS, 'release-bundle'].toSorted())
  assert.deepEqual(devBuild.scopes, ['docs', 'ts'])
  // 検査のスクリプト自体は、検証のスクリプトなので全部（release-bundle も含む）
  const self = plan('scripts/verify-release-bundle.ts')
  assert.equal(self.isFull, true)
  assert.equal(isRequired(self, 'release-bundle'), true)
  // 全部を実行する変更では実行する（main に回さない）
  assert.equal(isRequired(plan('Cargo.lock'), 'release-bundle'), true)
  assert.equal(isRequired(fullPlan('テスト'), 'release-bundle'), true)
  // 関係の無いファイルでは実行しない（他の入口・設定・説明の Markdown）
  for (const file of [
    'packages/app-core/src/app-api.ts',
    'packages/app/src/main.ts',
    'apps/electron/src/main/main.ts',
    'apps/tauri/vitest.config.ts',
    'apps/tauri/src/platform.ts',
    'apps/web/README.md',
    'docs/04_frontend.md',
  ]) {
    assert.equal(isReleaseBundleInput(file), false, file)
    assert.equal(plan(file).run.has('release-bundle'), false, file)
  }
  // 範囲ごとのスクリプト: ts に入り、docs・rust・wasm には入らない
  assert.ok(SCOPE_STEPS.ts?.includes('release-bundle'))
  for (const name of ['docs', 'rust', 'wasm'] as const) {
    assert.equal(SCOPE_STEPS[name]?.includes('release-bundle'), false, name)
  }
})

void test('withDependents: 推移的な依存をたどり、循環しても止まる', () => {
  assert.deepEqual(
    withDependents(new Set(['a']), [
      { name: 'a', deps: ['c'] },
      { name: 'b', deps: ['a'] },
      { name: 'c', deps: ['b'] },
    ]),
    ['a', 'b', 'c'],
  )
})

void test('fullPlan と isRequired: 範囲を判定できない全部の計画は、どのステップも必要（main に回さない）', () => {
  const result = fullPlan('テスト')
  assert.equal(isRequired(result, 'contract'), true)
  assert.equal(isRequired(result, 'e2e-electron'), true)
  assert.equal(isRequired(plan('docs/a.md'), 'contract'), false)
})

void test('範囲ごとのスクリプト: docs はどの範囲にも含まれ、full は全部', () => {
  assert.deepEqual(SCOPE_NAMES, ['docs', 'ts', 'rust', 'wasm', 'full'])
  for (const name of ['ts', 'rust', 'wasm'] as const) {
    for (const step of SCOPE_STEPS.docs ?? []) {
      assert.ok(SCOPE_STEPS[name]?.includes(step), `${name} に ${step}`)
    }
  }
  assert.equal(SCOPE_STEPS.full, undefined)
  // 重い工程は docs に入らない（ADR-0010 D9）
  for (const heavy of ['clippy', 'test-rust', 'tauri', 'wasm-check', 'contract', 'e2e-electron']) {
    assert.equal(SCOPE_STEPS.docs?.includes(heavy), false)
  }
  // Tauri 層の工程は rust の範囲に入る（#222）
  assert.ok(SCOPE_STEPS.rust?.includes('tauri'))
})

const MANIFEST = 'manifest_path'

void test('parseCargoMetadata: path の依存だけを、workspace の中の名前に絞って読む', () => {
  const root = join('/', 'repo')
  const json = JSON.stringify({
    packages: [
      {
        name: 'a',
        [MANIFEST]: join(root, 'crates', 'a', 'Cargo.toml'),
        dependencies: [{ name: 'serde' }, { name: 'b', path: join(root, 'crates', 'b') }],
      },
      { name: 'b', [MANIFEST]: join(root, 'crates', 'b', 'Cargo.toml'), dependencies: [] },
    ],
  })
  assert.deepEqual(parseCargoMetadata(json, root), [
    { name: 'a', dir: 'crates/a', deps: ['b'] },
    { name: 'b', dir: 'crates/b', deps: [] },
  ])
})

void test('parsePackageDeps: dependencies・devDependencies のうち workspace のパッケージだけ', () => {
  const names = new Set(['@tepst/a', '@tepst/b'])
  assert.deepEqual(
    parsePackageDeps(
      { dependencies: { vue: '^3', '@tepst/a': 'workspace:*' }, devDependencies: { '@tepst/b': 'workspace:*' } },
      names,
    ),
    ['@tepst/a', '@tepst/b'],
  )
  assert.deepEqual(parsePackageDeps(null, names), [])
})

void test('loadWorkspace: 実際のリポジトリから読むと、この表の crate とパッケージがそろう', () => {
  const loaded = loadWorkspace(process.cwd())
  assert.ok(loaded !== undefined, 'cargo metadata と pnpm ls が使えること')
  assert.deepEqual(
    loaded.crates.map((c) => [c.name, c.dir, c.deps.toSorted()]).toSorted(),
    crates.map((c) => [c.name, c.dir, [...c.deps].toSorted()]).toSorted(),
  )
  assert.deepEqual(
    loaded.packages.map((p) => [p.name, p.dir, p.deps.toSorted()]).toSorted(),
    packages.map((p) => [p.name, p.dir, [...p.deps].toSorted()]).toSorted(),
  )
})

/**
 * git に渡す環境。Git のフックの中から実行されたときに、GIT_DIR などが外のリポジトリを指したままにならないよう、
 * GIT_ で始まる変数を除く。システムの設定（/etc/gitconfig など）も読まない。
 */
const gitEnv = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1',
})

/** 一時リポジトリで git を実行する。利用者の設定（署名・フックなど）に左右されないよう、必要な設定を渡す */
const gitIn = (cwd: string, ...args: string[]): string => {
  const result = spawnSync(
    'git',
    [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=',
      ...args,
    ],
    { cwd, encoding: 'utf8', env: gitEnv() },
  )
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout
}

const writeIn = (root: string, file: string, text: string): void => {
  mkdirSync(join(root, dirname(file)), { recursive: true })
  writeFileSync(join(root, file), text)
}

void test('changedFiles: リネームの移動元・削除・未コミット・未追跡・非 ASCII のファイル名を、そのままのパスで返す', () => {
  const root = mkdtempSync(join(tmpdir(), 'tepst-verify-scope-'))
  try {
    gitIn(root, 'init', '--quiet', '--initial-branch=main')
    writeIn(root, 'fixtures/v1/foo.json', '{"a": 1}\n')
    writeIn(root, 'crates/a/src/gone.rs', 'fn main() {}\n')
    writeIn(root, 'crates/a/src/edit.rs', 'fn a() {}\n')
    writeIn(root, 'keep.txt', 'keep\n')
    gitIn(root, 'add', '-A')
    gitIn(root, 'commit', '--quiet', '-m', 'base')
    gitIn(root, 'branch', 'base')
    // コミットした変更: リネーム（内容は同じ）・削除・日本語の名前のファイルの追加
    mkdirSync(join(root, 'docs/examples'), { recursive: true })
    gitIn(root, 'mv', 'fixtures/v1/foo.json', 'docs/examples/foo.json')
    gitIn(root, 'rm', '--quiet', 'crates/a/src/gone.rs')
    writeIn(root, 'docs/日本語.md', '# 見出し\n')
    gitIn(root, 'add', '-A')
    gitIn(root, 'commit', '--quiet', '-m', 'change')
    // まだコミットしていない変更と、追跡していないファイル（.gitignore したものは入らない）
    writeIn(root, 'crates/a/src/edit.rs', 'fn b() {}\n')
    writeIn(root, 'apps/web/新規.ts', 'export {}\n')
    writeIn(root, '.gitignore', 'ignored.txt\n')
    writeIn(root, 'ignored.txt', 'x\n')

    assert.deepEqual(changedFiles('base', root), [
      '.gitignore',
      'apps/web/新規.ts',
      'crates/a/src/edit.rs',
      'crates/a/src/gone.rs',
      'docs/examples/foo.json',
      'docs/日本語.md',
      'fixtures/v1/foo.json',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('changedFiles: 基準が無いなど、git が失敗したら undefined（全部を実行する側に倒す）', () => {
  const root = mkdtempSync(join(tmpdir(), 'tepst-verify-scope-'))
  try {
    gitIn(root, 'init', '--quiet', '--initial-branch=main')
    writeIn(root, 'a.txt', 'a\n')
    gitIn(root, 'add', '-A')
    gitIn(root, 'commit', '--quiet', '-m', 'base')
    assert.equal(changedFiles('no-such-ref', root), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('planChanged: 追跡しているファイルは、どれも「範囲を判定できない」にならない（新しい設定ファイルの追加に気づくため）', () => {
  const loaded = loadWorkspace(process.cwd())
  assert.ok(loaded !== undefined, 'cargo metadata と pnpm ls が使えること')
  const tracked = gitIn(process.cwd(), 'ls-files', '-z')
    .split('\0')
    .filter((f) => f !== '')
  assert.ok(tracked.length > 0)
  const unknown = tracked.filter((file) =>
    planChanged([file], loaded).fullReasons.some((reason) => reason.endsWith('（範囲を判定できないファイル）')),
  )
  assert.deepEqual(unknown, [])
})

void test('planChanged: lint の設定ファイル（commitlint・textlint・markdownlint・typos・lychee）は軽い工程だけ', () => {
  for (const file of [
    '.commitlintrc.yml',
    '.commitlintrc.json',
    '.textlintignore',
    '.textlintrc.yml',
    '.markdownlintignore',
    '.markdownlint-cli2.jsonc',
    '_typos.toml',
    '.typos.toml',
    'typos.toml',
    '.lycheeignore',
  ]) {
    const plan = planChanged([file], workspace)
    assert.equal(plan.isFull, false, file)
    assert.deepEqual(plan.scopes, ['docs'], file)
  }
})

void test('main に回す（#435 のレビュー）: tepst-native は境界。判定できないファイルがあれば回さない。境界でない crate の変更は理由つきで回す', () => {
  // napi がファイル・フォントの I/O に使う
  assert.equal(isContractBoundary('crates/tepst-native/src/lib.rs'), true)
  assert.equal(isRequired(plan('crates/tepst-native/src/lib.rs'), 'contract'), true)
  // 範囲を判定できないファイル: 全部を実行し、何も main に回さない（不確かなら全部。ADR-0010 D3）
  const unknown = plan('Cargo.lock', 'some-new.config.json')
  assert.equal(isRequired(unknown, 'contract'), true)
  assert.equal(isRequired(unknown, 'e2e-electron'), true)
  // privacy（公開ツリーの検査。#562）だけは、変更によらず main に回す（PR の変更の正しさとは関係しないため）
  assert.deepEqual([...(unknown.deferred?.keys() ?? [])], ['privacy'])
  // 境界でない crate（tepst-convert）と Tauri 層: contract は main に回し、その理由を残す（マージ後の数え方に使う）
  for (const file of ['crates/tepst-convert/src/lib.rs', 'apps/tauri/src-tauri/src/main.rs']) {
    const result = plan(file)
    assert.equal(isRequired(result, 'contract'), false, file)
    assert.match(result.deferred?.get('contract') ?? '', /エンジンの境界ではない/, file)
  }
  // UI だけの変更では、そもそも contract に関わらないので、回したことにしない
  assert.equal(plan('packages/ui/src/index.ts').deferred?.has('contract') ?? false, false)
})

void test('privacy（#562）: PR では範囲によらず実行せず main に回す。公開の設定（private/・publish/）は軽い工程だけ', () => {
  assert.ok(MAIN_ONLY_STEPS.includes('privacy'))
  for (const files of [['docs/README.md'], ['packages/ui/src/index.ts'], ['Cargo.lock'], ['some-new.config.json']]) {
    const result = plan(...files)
    assert.equal(isRequired(result, 'privacy'), false, files.join())
    assert.match(result.deferred?.get('privacy') ?? '', /pnpm check:privacy/, files.join())
  }
  assert.equal(isRequired(fullPlan('テスト'), 'privacy'), true)
  for (const file of ['private/ng-words.txt', 'private/publish-allow.txt', 'publish/.github/ISSUE_TEMPLATE/bug.yml']) {
    const result = plan(file)
    assert.equal(result.isFull, false, file)
    assert.deepEqual(steps(result), [...ALWAYS].toSorted(), file)
  }
})
