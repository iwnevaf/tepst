// 初版: Claude Code / claude-sonnet-5-5 / 2026-11-10 (#199)
// PR の前に、CI の必須チェックと同じ検証をローカルで全部実行する（docs/08_testing.md §5）。
// 使い方は USAGE（--help）を参照。
// 範囲選択（--changed）と範囲ごとのスクリプト（--scope、pnpm verify:<範囲>）は scripts/verify-scope.ts（08 §5.3）。
// 静的解析を先に実行し、失敗があればテスト・ビルドは実行しない（08 §5.1。#434）。最後に PR 本文へ貼れる Markdown の要約を出す。
// worktree をまたいで 1 つずつ実行する（排他ロック。scripts/verify-lock.ts、08 §5.8）。
// 工程ごとにピークメモリを測り、cargo・Vitest・pnpm -r の並列度に上限を設ける（scripts/verify-memory.ts、08 §5.7）。
// 要約の末尾に検証の証跡（検証コードつき）を付け、pnpm verify:check で照合できるようにする（scripts/verify-evidence.ts、08 §5.6）。
// 終了コード: 0 = 全部実行して失敗なし、1 = 失敗・未導入のツール・外したステップがある、2 = 使い方の誤り、
// 3 = 予期しないエラー、4 = ロックの待機の上限を過ぎた。

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { totalmem } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { PRIVATE_DIR } from './publish-tree.ts'
import {
  digestLog,
  EVIDENCE_VERSION,
  extractMetrics,
  formatEvidenceBlock,
  hashScript,
  roundSeconds,
  sealEvidence,
  type Evidence,
  type StepEvidence,
} from './verify-evidence.ts'
import {
  acquireLock,
  cleanWorkspaceMembers,
  decideTargetDir,
  describeHolder,
  formatHolder,
  LOCK_FILE,
  newLockInfo,
  queueDirOf,
  releaseLock,
  type LockInfo,
} from './verify-lock.ts'
import {
  constraintNote,
  createCsvLog,
  formatGiB,
  formatLimits,
  formatStepMemory,
  machineLimits,
  peakOf,
  startSampler,
  type MemorySample,
  type ResolvedLimits,
  type StepMemory,
} from './verify-memory.ts'
import { SKIP_NOTE as PRIVACY_SKIP_NOTE } from './verify-privacy.ts'
import {
  changedFiles,
  fullPlan,
  isRequired,
  loadWorkspace,
  planChanged,
  SCOPE_LABELS,
  SCOPE_NAMES,
  SCOPE_STEPS,
  TAURI_CRATE,
  type Plan,
  type ScopeName,
} from './verify-scope.ts'

export interface Step {
  /** `--only` / `--skip` で指す名前 */
  readonly name: string
  /** 対応する CI のジョブ（docs/07_build_and_release.md §3.1） */
  readonly ci: string
  /** 実行するコマンド。shell を通すので pnpm（Windows では .cmd）もそのまま書ける */
  readonly command: string
  /** 未導入ならスキップ（未導入）にするツールの実行ファイル名 */
  readonly tool?: string
  /** 未導入のときの案内 */
  readonly hint?: string
  /** true なら、ツールが未導入のときは任意の工程として省く（スキップ。終了コードに影響しない） */
  readonly optionalTool?: boolean
  /** 成功した後に存在するはずのパス（リポジトリのルートからの相対）。無ければ失敗にする（成功したのに成果物が無いのを見逃さない） */
  readonly expects?: string
}

export type Status = 'pass' | 'fail' | 'skip'

/**
 * スキップの理由。`missing`（ツール未導入）と `excluded`（--only / --skip で外した、変更範囲から必要なのに
 * --scope の範囲の外）は、検証が抜けているので、既定では終了コードを 1 にする。`benign` は検査する対象が
 * 無いだけのもの。`scoped` は範囲選択で要らないと判定したもの（終了コードに影響しない。要約の見出しで区別する）。
 * `aborted` は、前の段（静的解析）の失敗で実行しなかったもの（その失敗で終了コードは 1 になる。#434）。
 */
export type SkipReason = 'missing' | 'excluded' | 'benign' | 'scoped' | 'aborted'

export interface Result {
  readonly step: Step
  readonly status: Status
  readonly seconds: number
  readonly note: string
  readonly reason?: SkipReason
  /** 実行中のメモリ。実行しなかったステップには無い */
  readonly memory?: StepMemory
  /** 終了コード。実行しなかったステップには無い（証跡に載せる） */
  readonly exitCode?: number
  /** ログのパス。実行しなかったステップには無い（証跡に、ハッシュと行数・結果の数値を載せる） */
  readonly logPath?: string
}

export interface Options {
  readonly only: readonly string[]
  readonly skip: readonly string[]
  readonly base: string | undefined
  readonly list: boolean
  readonly allowMissingTools: boolean
  readonly allowPartial: boolean
  /** 変更範囲だけを実行する（08 §5.3） */
  readonly changed: boolean
  /** 全部を実行する */
  readonly full: boolean
  /** 範囲ごとのスクリプトの範囲（pnpm verify:<範囲>） */
  readonly scope: ScopeName | undefined
  readonly help: boolean
  /** 排他ロックを取らない（08 §5.8） */
  readonly noLock: boolean
  /** ロックの待機の上限（分）。undefined なら既定（LOCK_TIMEOUT_MINUTES） */
  readonly lockTimeoutMinutes: number | undefined
  /** 共有の CARGO_TARGET_DIR を使わず、worktree の target/ を使う */
  readonly noSharedTarget: boolean
  /** 前の段（静的解析）が失敗しても、後ろの段を実行する（#434） */
  readonly noFailFast: boolean
}
/**
 * 範囲の指定が無いときの動き。ADR-0010 D3 のとおり --changed にする（08 §5.1）。
 * 全部を実行するのは --full（pnpm verify:full）。
 */
export const DEFAULT_MODE: 'full' | 'changed' = 'changed'

/** ロックの待機の既定の上限（分）。キャッシュの無い全部の検証 3 回分ほど */
export const LOCK_TIMEOUT_MINUTES = 120

export const USAGE = `使い方: pnpm verify:local [オプション]（docs/08_testing.md §5）
  --only a,b              指定したステップだけ実行する（--allow-partial が無いと終了コード 1）
  --skip a,b              指定したステップを外す（同上）
  --base <ref>            比べる基準（既定: origin/main との分岐点）
  --list                  ステップの一覧を出す（ロックは取らない）
  --allow-missing-tools   未導入のツールを許す
  --allow-partial         --only / --skip で外したステップを許す
  --no-lock               排他ロックを取らない（共有の CARGO_TARGET_DIR も使わない）
  --lock-timeout <分>     ロックの待機の上限（既定: ${String(LOCK_TIMEOUT_MINUTES)} 分。0 なら待たない。前に待機者がいれば取らずに終わる）
  --no-shared-target      共有の CARGO_TARGET_DIR を使わず、worktree の target/ を使う
  --no-fail-fast          静的解析が失敗しても、テスト・ビルドの工程を実行する（既定は実行しない）
  --changed               変更範囲だけを実行する（既定。08 §5.3）
  --full                  全部を実行する（pnpm verify:full）
  --scope <範囲>          範囲ごとのスクリプトの範囲（pnpm verify:<範囲>）
  --help                  この説明を出す（ロックは取らない）`

/** 実行しない操作（--list・--help）ではロックを取らない */
export const needsLock = (options: Pick<Options, 'list' | 'help' | 'noLock'>): boolean =>
  !options.list && !options.help && !options.noLock

/**
 * ログ・要約・memory.csv を書く場所を変える環境変数（既定は target/verify-local）。
 * test-scripts の中から起動するテストが、親の記録を消さないようにするために使う。
 */
export const LOG_DIR_ENV = 'TEPST_VERIFY_LOG_DIR'

/** 使い方の誤り。終了コード 2 にする */
export class UsageError extends Error {}

const quote = (value: string): string => {
  return `"${value.replaceAll('"', String.raw`\"`)}"`
}

/**
 * ステップの一覧。コマンドは停止前の CI（07 §3.1）の必須ジョブとそろえる。必須のチェックを変えたら、ここと docs/08_testing.md §5.2 の表も直す。
 * 順序は 2 段にする（#434）: 前の段は静的解析（STATIC_STEPS）、後ろの段はテスト・ビルド。前の段に失敗があれば、後ろの段は実行しない。
 */
const buildSteps = (base: string, narrow?: Plan): readonly Step[] => [
  { name: 'install', ci: '全ジョブ', command: 'pnpm install --frozen-lockfile' },
  { name: 'fmt', ci: 'lint', command: 'cargo fmt --all --check' },
  {
    name: 'clippy',
    ci: 'lint',
    command: `cargo clippy --locked ${cargoTargets(narrow)} --all-targets --all-features -- -D warnings`,
  },
  {
    name: 'gen-types',
    ci: 'lint / test-ts',
    command: 'pnpm gen:types',
    expects: 'packages/platform/src/generated',
  },
  { name: 'lint', ci: 'lint', command: 'pnpm lint' },
  { name: 'typos', ci: 'lint', command: 'typos', tool: 'typos', hint: 'cargo binstall typos-cli@1.51.1' },
  // 停止前の CI は './**/*.md' を渡していたが、Windows ではその glob が node_modules の README まで拾って落ちる
  // （lychee.toml の exclude_path が `/` 区切りだけを見るため）。Git が追跡している Markdown に絞れば、
  // 対象は CI と同じ（CI のチェックアウトも追跡しているファイルだけ）。
  {
    name: 'lychee',
    ci: 'lint',
    command: 'git ls-files "*.md" | lychee --files-from -',
    tool: 'lychee',
    hint: 'cargo binstall lychee@0.24.2',
  },
  {
    name: 'commitlint',
    ci: 'lint',
    command: `pnpm exec commitlint --from ${quote(base)} --to HEAD --verbose`,
  },
  {
    name: 'gitleaks',
    ci: 'lint',
    command: `gitleaks git --no-banner --redact --log-opts=${quote(`${base}..HEAD`)} .`,
    tool: 'gitleaks',
    hint: 'winget install Gitleaks.Gitleaks（v8.30.1）',
  },
  { name: 'typecheck', ci: 'test-ts', command: pnpmTargets(narrow, 'typecheck') },
  // ここから後ろの段（テスト・ビルド）。前の段（静的解析）に失敗があれば実行しない（#434）
  {
    name: 'deny',
    ci: 'lint',
    command: 'cargo deny --locked check',
    tool: 'cargo-deny',
    hint: 'cargo binstall cargo-deny@0.20.2',
  },
  {
    name: 'machete',
    ci: 'lint',
    command: 'cargo machete',
    tool: 'cargo-machete',
    hint: 'cargo binstall cargo-machete@0.9.2',
  },
  { name: 'test-rust', ci: 'test-rust', command: `cargo test --locked ${cargoTargets(narrow)} --all-features` },
  tauriStep(process.platform),
  {
    name: 'wasm-check',
    ci: 'wasm-check',
    command:
      'cargo build --locked -p tepst-model -p tepst-convert -p tepst-render --target wasm32-unknown-unknown && pnpm check:wasm-size',
    tool: 'wasm-pack',
    hint: 'cargo binstall wasm-pack@0.15.1',
  },
  { name: 'test-ts', ci: 'test-ts', command: pnpmTargets(narrow, 'test') },
  { name: 'test-scripts', ci: '（ローカルのみ）', command: 'pnpm test:scripts' },
  // 本番ビルドに開発版だけの項目が入らないことの検査（04 §5.5。#327）。Tauri・Electron の renderer の Vite のビルドだけで、Rust・WASM は要らない
  { name: 'release-bundle', ci: '（ローカルのみ）', command: 'pnpm check:release-bundle' },
  // 公開ツリーの秘匿情報の検査（ADR-0013 の D7。#562）。private/ が無ければスキップ（precheck。D14）。
  // 公開前の整理（#561・#565）が済むまでは落ちるので、後ろの段に置き、PR では実行せず main の全部の検証に回す（MAIN_ONLY_STEPS）
  { name: 'privacy', ci: '（ローカルのみ）', command: 'pnpm check:privacy' },
  {
    name: 'contract',
    ci: 'contract',
    command: 'pnpm test:contract',
    tool: 'wasm-pack',
    hint: 'cargo binstall wasm-pack@0.15.1',
  },
  { name: 'e2e-electron', ci: '（ローカルのみ）', command: 'pnpm test:e2e:electron' },
]

/**
 * 前の段（静的解析）のステップ。短い時間で分かる誤りを先にまとめて出す。1 つ失敗しても前の段の残りは実行し、
 * 前の段に失敗があれば、後ろの段（テスト・ビルド）を実行せずに終える（--no-fail-fast で最後まで実行する。#434）。
 * `deny`・`machete` は後ろの段に置く（新しい勧告など、変更と関係なく落ちることがあり、テストの結果まで止めないため）。
 */
export const STATIC_STEPS: readonly string[] = [
  'install',
  'fmt',
  'clippy',
  'gen-types',
  'lint',
  'typos',
  'lychee',
  'commitlint',
  'gitleaks',
  'typecheck',
]

/** 全部のステップの名前（実行する順）。verify:check が、必要な工程を照合するのに使う */
export const stepNames = (): readonly string[] => buildSteps('').map((step) => step.name)

/**
 * cargo の対象。範囲選択では、変更した crate とそれに依存する crate を `-p` で並べる（Plan.crates は Tauri 層を含まない）。
 * それ以外は workspace 全体から Tauri 層を外す。Tauri 層は `tauri` の工程で検証する（tauriStep。07 §3.1）。
 */
export const cargoTargets = (narrow: Plan | undefined): string =>
  narrow === undefined || narrow.isFull || narrow.crates.length === 0
    ? `--workspace --exclude ${TAURI_CRATE}`
    : narrow.crates.map((name) => `-p ${name}`).join(' ')

/** Tauri 層を cargo-xwin で検証するときの Windows の target */
export const TAURI_WINDOWS_TARGET = 'x86_64-pc-windows-msvc'

/**
 * Tauri 層の工程（07 §3.1。iwnevaf 決定 / 2026-11-12 / 会話、#222）。Windows でビルドできることを確かめる。
 * - Windows: clippy と cargo test を必須で実行する（workspace の clippy・test-rust から外した分）。
 * - それ以外: cargo-xwin があれば Windows 向けにクロスで clippy をかける（必須にしない。未導入ならスキップ）。
 *   Linux のネイティブの Tauri のビルド（GTK が要る）は、検証の範囲に入れない。
 */
export const tauriStep = (platform: NodeJS.Platform): Step =>
  platform === 'win32'
    ? {
        name: 'tauri',
        ci: 'lint / test-rust',
        command: `cargo clippy --locked -p ${TAURI_CRATE} --all-targets --all-features -- -D warnings && cargo test --locked -p ${TAURI_CRATE} --all-features`,
      }
    : {
        name: 'tauri',
        ci: '（Windows 向けの確認）',
        command: `cargo xwin clippy --locked -p ${TAURI_CRATE} --target ${TAURI_WINDOWS_TARGET} --all-targets --all-features -- -D warnings`,
        tool: 'cargo xwin',
        hint: `任意。cargo binstall cargo-xwin と rustup target add ${TAURI_WINDOWS_TARGET}（07 §1）`,
        optionalTool: true,
      }

/** pnpm の対象。範囲選択では、変更したパッケージとそれに依存するパッケージを `--filter` で並べる */
export const pnpmTargets = (narrow: Plan | undefined, script: 'typecheck' | 'test'): string =>
  narrow === undefined || narrow.isFull || narrow.packages.length === 0
    ? `pnpm ${script}`
    : `pnpm -r ${narrow.packages.map((name) => `--filter ${quote(name)}`).join(' ')} run ${script}`

/** 実行ファイルが PATH にあるか（`--version` が起動できるか） */
const hasTool = (tool: string): boolean => {
  // コマンドを 1 本の文字列で渡す（引数つきで shell を使うと Node の DEP0190 警告が出る）
  const result = spawnSync(`${tool} --version`, { stdio: 'ignore', shell: true })
  return result.error === undefined && result.status === 0
}

const git = (...args: string[]): string => {
  return spawnSync('git', args, { encoding: 'utf8' }).stdout.trim()
}

/** 変更の基準にする ref。CI の `pull_request.base.sha` に当たるもの（origin/main と HEAD の分岐点） */
const resolveBase = (requested: string | undefined): string => {
  const ref = requested ?? 'origin/main'
  return git('merge-base', ref, 'HEAD') || ref
}

const parseNames = (flag: string, value: string | undefined): readonly string[] => {
  const names = (value ?? '').split(',').filter((name) => name !== '')
  if (names.length === 0) {
    throw new UsageError(`${flag} にはステップ名が要る（例: ${flag} fmt,clippy。--list で一覧を出す）`)
  }
  return names
}

export const parseArgs = (argv: readonly string[]): Options => {
  let options: Options = {
    only: [],
    skip: [],
    base: undefined,
    list: false,
    allowMissingTools: false,
    allowPartial: false,
    changed: false,
    full: false,
    scope: undefined,
    help: false,
    noLock: false,
    lockTimeoutMinutes: undefined,
    noSharedTarget: false,
    noFailFast: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    const value = argv[index + 1]
    if (arg === '--list') {
      options = { ...options, list: true }
    } else if (arg === '--changed') {
      options = { ...options, changed: true }
    } else if (arg === '--full') {
      options = { ...options, full: true }
    } else if (arg === '--scope') {
      const scope = SCOPE_NAMES.find((name) => name === value)
      if (scope === undefined) {
        throw new UsageError(`--scope には ${SCOPE_NAMES.join(' / ')} のどれかが要る`)
      }
      options = { ...options, scope }
      index += 1
    } else if (arg === '--help' || arg === '-h') {
      options = { ...options, help: true }
    } else if (arg === '--no-lock') {
      options = { ...options, noLock: true }
    } else if (arg === '--no-fail-fast') {
      options = { ...options, noFailFast: true }
    } else if (arg === '--no-shared-target') {
      options = { ...options, noSharedTarget: true }
    } else if (arg === '--lock-timeout') {
      if (value === undefined || !/^\d+$/.test(value)) {
        throw new UsageError('--lock-timeout には分（0 以上の整数）が要る')
      }
      options = { ...options, lockTimeoutMinutes: Number(value) }
      index += 1
    } else if (arg === '--allow-missing-tools') {
      options = { ...options, allowMissingTools: true }
    } else if (arg === '--allow-partial') {
      options = { ...options, allowPartial: true }
    } else if (arg === '--only') {
      options = { ...options, only: parseNames(arg, value) }
      index += 1
    } else if (arg === '--skip') {
      options = { ...options, skip: parseNames(arg, value) }
      index += 1
    } else if (arg === '--base') {
      if (value === undefined || value === '') {
        throw new UsageError('--base には ref が要る')
      }
      options = { ...options, base: value }
      index += 1
    } else {
      throw new UsageError(`未知の引数です: ${arg}`)
    }
  }
  if ([options.changed, options.full, options.scope !== undefined].filter(Boolean).length > 1) {
    throw new UsageError('--changed・--full・--scope は 1 つだけ指定する')
  }
  return options
}

/** 実行する範囲の決め方 */
export type Mode =
  { readonly kind: 'full' } | { readonly kind: 'changed' } | { readonly kind: 'scope'; readonly scope: ScopeName }

export const modeOf = (
  options: Pick<Options, 'changed' | 'full' | 'scope'>,
  defaultMode: 'full' | 'changed' = DEFAULT_MODE,
): Mode => {
  if (options.scope !== undefined) {
    return options.scope === 'full' ? { kind: 'full' } : { kind: 'scope', scope: options.scope }
  }
  if (options.full) {
    return { kind: 'full' }
  }
  return options.changed || defaultMode === 'changed' ? { kind: 'changed' } : { kind: 'full' }
}

/**
 * 範囲で外すステップ。--changed では要らないものを `scoped` にする。--scope では、範囲の外のうち、
 * 変更範囲から必要なものを `excluded`（終了コード 1）、要らないものを `scoped` にする。
 */
export const scopeSteps = (
  all: readonly Step[],
  mode: Mode,
  plan: Plan,
): { readonly selected: readonly Step[]; readonly scoped: readonly Result[] } => {
  if (mode.kind === 'full') {
    return { selected: all, scoped: [] }
  }
  const selected: Step[] = []
  const scoped: Result[] = []
  const inScope = mode.kind === 'scope' ? (SCOPE_STEPS[mode.scope] ?? []) : undefined
  for (const step of all) {
    const isNeeded = isRequired(plan, step.name)
    if (inScope === undefined ? isNeeded : inScope.includes(step.name)) {
      selected.push(step)
    } else if (mode.kind === 'scope' && isNeeded) {
      const why = plan.isFull ? `全部を実行する変更（${plan.fullReasons.join('、')}）` : (plan.run.get(step.name) ?? '')
      scoped.push({
        step,
        status: 'skip',
        seconds: 0,
        note: `変更範囲から必要（${why}）だが verify:${mode.scope} の範囲外`,
        reason: 'excluded',
      })
    } else {
      const deferredWhy = plan.deferred?.get(step.name)
      let note = mode.kind === 'scope' ? `範囲外（verify:${mode.scope} の対象外）` : '範囲外（変更に関わらない）'
      if (deferredWhy !== undefined) {
        note = `main の全部の検証で実行する（${deferredWhy}。docs/08_testing.md §5.3）`
      }
      scoped.push({ step, status: 'skip', seconds: 0, note, reason: 'scoped' })
    }
  }
  return { selected, scoped }
}

/** --only / --skip で、ステップの一部だけを選んだか */
export const isPartialSelection = (options: Pick<Options, 'only' | 'skip'>): boolean =>
  options.only.length > 0 || options.skip.length > 0

/**
 * 要約の「スクリプト」の行。後から、どの範囲で検証したかが分かるようにする（ADR-0010 D11）。
 * --only / --skip を使ったときは、指定したという事実だけを行の末尾に出す（実際に外れたかは、見出しと表で分かる）。
 */
export const scriptLine = (mode: Mode, plan: Plan | undefined, script: string, isPartial = false): string => {
  const partial = isPartial ? '。--only / --skip を指定（外した工程は表を参照）' : ''
  return `${scriptLineBase(mode, plan, script)}${partial}`
}

const scriptLineBase = (mode: Mode, plan: Plan | undefined, script: string): string => {
  if (mode.kind === 'full') {
    return `- スクリプト: \`${script}\`（全部）`
  }
  if (mode.kind === 'scope') {
    return `- スクリプト: \`${script}\`（範囲: ${mode.scope}。${SCOPE_LABELS[mode.scope]}）`
  }
  if (plan === undefined || plan.isFull) {
    const why = plan === undefined ? '' : `。理由: ${plan.fullReasons.join('、')}`
    return `- スクリプト: \`${script}\`（範囲選択の結果、全部${why}）`
  }
  const parts = [`相当する範囲: ${plan.scopes.join('・')}`]
  parts.push(`crate: ${plan.crates.length === 0 ? 'なし' : plan.crates.join('・')}`)
  parts.push(`package: ${plan.packages.length === 0 ? 'なし' : plan.packages.join('・')}`)
  return `- スクリプト: \`${script}\`（範囲選択。${parts.join('。')}）`
}

/**
 * --only / --skip で実行するステップと、外すステップを分ける（docs/08_testing.md §5.1）。
 * 名前は全部のステップ（範囲選択の前）と照合し、知らない名前は使い方の誤りにする。
 * outOfScope は範囲選択（scopeSteps）で外したステップの結果で、次のように組み合わせる。
 * - 範囲選択で既に外れたステップを --skip に書いても、何もしない（範囲選択の結果のまま）。
 * - --only に書いたステップは、範囲選択で外れていても実行する（実行者の明示の指示を優先する）。forced に名前を入れ、要約に出す。
 * - --only に書かなかったステップは、範囲選択で外れていればその結果のまま、そうでなければ `--only の対象外` にする。
 */
export const selectSteps = (
  all: readonly Step[],
  only: readonly string[],
  skip: readonly string[],
  outOfScope: readonly Result[] = [],
): { readonly selected: readonly Step[]; readonly excluded: readonly Result[]; readonly forced: readonly string[] } => {
  const unknown = [...only, ...skip].filter((name) => !all.some((step) => step.name === name))
  if (unknown.length > 0) {
    throw new UsageError(`知らないステップ名です: ${unknown.join(', ')}（--list で一覧を出す）`)
  }
  const selected: Step[] = []
  const excluded: Result[] = []
  const forced: string[] = []
  for (const step of all) {
    const out = outOfScope.find((r) => r.step.name === step.name)
    if (only.length > 0 && only.includes(step.name) && !skip.includes(step.name)) {
      selected.push(step)
      if (out !== undefined) {
        forced.push(step.name)
      }
      continue
    }
    if (out !== undefined) {
      excluded.push(out)
      continue
    }
    let note: string | undefined
    if (skip.includes(step.name)) {
      note = '--skip で除外'
    } else if (only.length > 0) {
      note = '--only の対象外'
    }
    if (note === undefined) {
      selected.push(step)
    } else {
      excluded.push({ step, status: 'skip', seconds: 0, note, reason: 'excluded' })
    }
  }
  return { selected, excluded, forced }
}

/** 範囲選択で、変更が 1 つも無かったときの注意の行（`main` で全部の検証のつもりで実行したときに気づけるように） */
export const emptyChangeLine = (mode: Mode, plan: Plan | undefined): string | undefined =>
  mode.kind === 'changed' && plan?.isEmpty === true
    ? '- 注意: 変更が無い（基準から HEAD まで・作業ツリーとも）ので、常に実行する軽い工程だけを実行する。全部の検証なら `pnpm verify:full`'
    : undefined

/** --only で、範囲選択の外のステップを実行したときの要約の行 */
export const forcedLine = (forced: readonly string[]): string | undefined =>
  forced.length === 0 ? undefined : `- --only の指定: ${forced.join('・')} は範囲外だが --only で指定したので実行した`

/**
 * 後ろの段（STATIC_STEPS の外）のステップを、前の段の失敗のために実行しないときの理由。実行するなら undefined（#434）
 */
export const abortReason = (
  step: Pick<Step, 'name'>,
  done: ReadonlyMap<string, Pick<Result, 'status'>>,
  options: Pick<Options, 'noFailFast'>,
): string | undefined => {
  if (options.noFailFast || STATIC_STEPS.includes(step.name)) {
    return undefined
  }
  const failed = STATIC_STEPS.filter((name) => done.get(name)?.status === 'fail')
  return failed.length === 0
    ? undefined
    : `静的解析の失敗（${failed.join('・')}）で実行しない。直してから実行し直すか、--no-fail-fast で最後まで実行する`
}

/** 終了コード。失敗のほか、未導入のツールと外したステップも、明示のフラグが無い限り 1 にする */
export const exitCodeOf = (
  results: readonly Result[],
  options: Pick<Options, 'allowMissingTools' | 'allowPartial'>,
): number => {
  const hasProblem = results.some(
    (r) =>
      r.status === 'fail' ||
      (r.reason === 'missing' && !options.allowMissingTools) ||
      (r.reason === 'excluded' && !options.allowPartial),
  )
  return hasProblem ? 1 : 0
}

/**
 * 所要時間の表示。1 分未満は小数 1 桁の秒、それ以上は分と秒。
 * 先に秒を整数に丸めてから分に分けるので、119.5 秒が「1分60秒」にならない（2分0秒）。59.95 秒以上も「60.0秒」にならず、1分0秒と出る。
 */
export const formatDuration = (seconds: number): string => {
  if (seconds < 59.95) {
    return `${seconds.toFixed(1)}秒`
  }
  const whole = Math.round(seconds)
  return `${String(Math.floor(whole / 60))}分${String(whole % 60)}秒`
}

const LABELS: Record<Status, string> = { pass: '成功', fail: '失敗', skip: 'スキップ' }

/** 要約の見出し。完全に成功した場合と、スキップ・一部のみ実行・範囲選択の場合を区別する */
export const summaryHeading = (results: readonly Result[]): string => {
  const failed = results.filter((r) => r.status === 'fail').length
  // 範囲選択で外したもの（scoped）は「スキップ」に数えず、見出しの先頭で範囲選択だと示す
  const skipped = results.filter((r) => r.status === 'skip' && r.reason !== 'scoped').length
  let head = '失敗なし'
  if (failed > 0) {
    const isAborted = results.some((r) => r.reason === 'aborted')
    head = `失敗 ${String(failed)} 件${isAborted ? '（静的解析の失敗で、テスト・ビルドは未実行）' : ''}`
  } else if (skipped > 0) {
    head = `失敗なし・スキップ ${String(skipped)} 件`
  }
  const partial = results.some((r) => r.reason === 'excluded') ? '一部のみ実行（全部ではない）。' : ''
  const scoped = results.some((r) => r.reason === 'scoped') ? '範囲選択（全部ではない）。' : ''
  return `ローカル検証（\`pnpm verify:local\`）: ${scoped}${partial}${head}`
}

/** コマンドを実行し、出力はログファイルに溜める。失敗したときだけ末尾を画面に出す */
const run = async (
  step: Step,
  logPath: string,
  extraEnv: Readonly<Record<string, string>>,
  onSample: (sample: MemorySample) => void,
): Promise<Result> => {
  const started = Date.now()
  const log = createWriteStream(logPath)
  const sampler = startSampler(undefined, undefined, onSample)
  const child = spawn(step.command, {
    shell: true,
    // POSIX では子を新しいプロセスグループにして、シグナルを受けたときにグループごと止められるようにする。
    // Windows の detached は新しいコンソールを開くので使わず、taskkill /T で木ごと止める（stopChild）
    detached: process.platform !== 'win32',
    env: { ...process.env, ...extraEnv, FORCE_COLOR: '0', NO_COLOR: '1', CARGO_TERM_COLOR: 'never' },
  })
  running = child
  sampler.attach(child.pid)
  child.stdout.pipe(log, { end: false })
  child.stderr.pipe(log, { end: false })
  const code = await new Promise<number>((resolve) => {
    child.on('error', () => {
      resolve(-1)
    })
    child.on('close', (value) => {
      resolve(value ?? -1)
    })
  })
  running = undefined
  const memory = sampler.stop()
  log.end()
  await new Promise<void>((resolve) => {
    log.on('close', () => {
      resolve()
    })
  })
  const seconds = (Date.now() - started) / 1000
  if (code === 0) {
    return { step, status: 'pass', seconds, note: '', memory, exitCode: code, logPath }
  }
  const tail = readFileSync(logPath, 'utf8').trimEnd().split('\n').slice(-25).join('\n')
  console.log(`--- ${step.name} の出力の末尾（全文: ${logPath}）\n${tail}\n---`)
  return {
    step,
    status: 'fail',
    seconds,
    note: `終了コード ${String(code)}。ログ: ${logPath}`,
    memory,
    exitCode: code,
    logPath,
  }
}

/** 要約のメモリの行。計測が無ければ（全部スキップ）総量だけ */
export const memoryLine = (results: readonly Result[], total: number, constrained?: number): string => {
  const peak = peakOf(results)
  const head = `- メモリ: 総量 ${formatGiB(total)}${constraintNote(total, constrained) ?? ''}`
  if (peak === undefined) {
    return head
  }
  const ratio = Math.round((peak.memory.peak / peak.memory.total) * 100)
  return `${head}、全体のピーク ${formatGiB(peak.memory.peak)}（${String(ratio)}%。\`${peak.name}\` の実行中）`
}

export const markdownSummary = (
  results: readonly Result[],
  context: {
    readonly base: string
    readonly total: number
    readonly head: string
    readonly clean: boolean
    readonly limits: ResolvedLimits
    readonly totalMemory: number
    /** cgroup などの上限（`process.constrainedMemory()`）。無ければ省く */
    readonly constrainedMemory?: number
    /** 排他ロックと CARGO_TARGET_DIR の行（scripts/verify-lock.ts。08 §5.8） */
    readonly extraLines: readonly string[]
    /** 範囲を決めた後にコミット・作業ツリーが変わったときの警告の行（driftLine）。無ければ省く */
    readonly drift?: string
  },
): string => {
  const rows = results.map(({ step, status, seconds, note, memory }) => {
    const detail = { pass: '', fail: note, skip: note }[status]
    const time = status === 'skip' ? '-' : formatDuration(seconds)
    const mem = memory === undefined ? '-' : formatStepMemory(memory)
    return `| ${step.name} | ${step.ci} | ${LABELS[status]} | ${time} | ${mem} | ${detail} |`
  })
  const notRun = results.filter(
    (r) => r.status === 'skip' && r.reason !== 'benign' && r.reason !== 'scoped' && r.reason !== 'aborted',
  )
  const aborted = results.filter((r) => r.reason === 'aborted')
  const lines = [
    `${summaryHeading(results)} / 合計 ${formatDuration(context.total)}`,
    '',
    `- コミット: \`${context.head}\`（基準: \`${context.base.slice(0, 7)}\`）、作業ツリー: ${context.clean ? '変更なし' : '未コミットの変更あり'}`,
    ...(context.drift === undefined ? [] : [context.drift]),
    `- 環境: ${process.platform} / Node ${process.version}`,
    memoryLine(results, context.totalMemory, context.constrainedMemory),
    `- 並列度の上限: ${formatLimits(context.limits)}`,
    ...context.extraLines,
    '',
    '| ステップ | 元の CI のジョブ | 結果 | 所要時間 | ピークメモリ（全体 / 増分 / 子） | 備考 |',
    '|---|---|---|---|---|---|',
    ...rows,
  ]
  if (aborted.length > 0) {
    lines.push(
      '',
      `静的解析に失敗したので、テスト・ビルドの工程（${aborted.map((r) => r.step.name).join('・')}）を実行していない。直してから実行し直す（docs/08_testing.md §5.1）。`,
    )
  }
  if (notRun.length > 0) {
    lines.push(
      '',
      `実行していないステップ（${notRun.map((r) => r.step.name).join('・')}）は、PR 本文に理由を書き、レビューで確かめてもらうこと（docs/08_testing.md §5.4）。`,
    )
  }
  return lines.join('\n')
}

/** 実行前に決まるスキップ・失敗。無ければ undefined */
const precheck = (step: Step, base: string): Omit<Result, 'step' | 'seconds'> | undefined => {
  if (step.tool !== undefined && !hasTool(step.tool)) {
    if (step.optionalTool === true) {
      return {
        status: 'skip',
        note: `任意の工程で、${step.tool} が未導入（入れ方: ${step.hint ?? '07 §1'}）`,
        reason: 'benign',
      }
    }
    return {
      status: 'skip',
      note: `未導入（${step.tool}。入れ方: ${step.hint ?? '07 §1'}）`,
      reason: 'missing',
    }
  }
  if (step.name === 'commitlint' && git('rev-list', '--count', `${base}..HEAD`) === '0') {
    return { status: 'skip', note: '基準からのコミットが無い', reason: 'benign' }
  }
  // private/ が無い（公開リポジトリ）なら、検査する NG ワードの一覧が無い（ADR-0013 の D14）。スキップは要約とタグの条件で数える
  if (step.name === 'privacy' && !existsSync(PRIVATE_DIR)) {
    return { status: 'skip', note: PRIVACY_SKIP_NOTE, reason: 'benign' }
  }
  // パイプラインの終了コードは lychee のものなので、対象が 0 件で黙って成功しないようにする
  if (step.name === 'lychee' && git('ls-files', '*.md') === '') {
    return { status: 'fail', note: '追跡している Markdown が 0 件' }
  }
  return undefined
}

/** コミットと作業ツリーの状態（範囲を決めた時点と、要約を作る時点で比べる） */
export interface TreeState {
  /** HEAD の短い SHA */
  readonly head: string
  /** `git status --porcelain` が空か */
  readonly clean: boolean
}

const treeLabel = (state: TreeState): string =>
  `コミット \`${state.head}\`、作業ツリー: ${state.clean ? '変更なし' : '未コミットの変更あり'}`

/**
 * 範囲を決めた時点から、要約を作る時点までに、HEAD か作業ツリーの状態（変更があるか）が変わったときの警告の行。
 * 変わっていなければ undefined。終了コードは変えない（要約を読む人が気づけるようにする）。
 */
export const driftLine = (planned: TreeState, now: TreeState): string | undefined =>
  planned.head === now.head && planned.clean === now.clean
    ? undefined
    : `- **警告:** 範囲を決めた時点（${treeLabel(planned)}）から、要約を作る時点（${treeLabel(now)}）までに変わった。` +
      'この要約は、今のコミット・作業ツリーを検証したものとは限らない。実行し直すこと'

const readTreeState = (): TreeState => ({
  head: git('rev-parse', '--short', 'HEAD'),
  clean: git('status', '--porcelain') === '',
})

/** 範囲選択の計画。判定に要るもの（Git・cargo metadata・pnpm ls）が読めなければ、全部を実行する */
const makePlan = (base: string, isBaseResolved: boolean): Plan => {
  if (!isBaseResolved) {
    return fullPlan(`基準（${base}）との分岐点が分からない`)
  }
  const files = changedFiles(base)
  const workspace = loadWorkspace(process.cwd())
  if (files === undefined || workspace === undefined) {
    return fullPlan('範囲を判定できない（git diff・cargo metadata・pnpm ls のどれかが失敗した）')
  }
  return planChanged(files, workspace)
}

/** package.json の `verify:*` のスクリプトが、あらかじめ渡す引数（package.json と同じことをテストで確かめる） */
export const presetArgs = (event: string): readonly string[] => {
  const name = event.slice('verify:'.length)
  if (name === 'changed' || name === 'full') {
    return [`--${name}`]
  }
  return (SCOPE_NAMES as readonly string[]).includes(name) ? ['--scope', name] : []
}

/**
 * 要約に出すスクリプトの名前。pnpm から起動したならその名前（verify:ts など）に、実行者が足した引数
 * （--only / --skip など）を付ける。それ以外はコマンドと引数。
 */
export const scriptName = (argv: readonly string[], event: string | undefined): string => {
  if (event?.startsWith('verify:') !== true) {
    return ['node scripts/verify-local.ts', ...argv].join(' ')
  }
  const preset = presetArgs(event)
  const extra = preset.every((arg, index) => argv[index] === arg) ? argv.slice(preset.length) : argv
  return [`pnpm ${event}`, ...extra].join(' ')
}

/** 実行中のステップの子プロセス。シグナルを受けたときに、ロックを解放する前に止める */
let running: ChildProcess | undefined

/** シグナルごとの終了コード（慣例の 128 + シグナル番号。SIGBREAK は Windows の 21） */
export const SIGNAL_EXIT_CODES: Readonly<Record<'SIGINT' | 'SIGTERM' | 'SIGHUP' | 'SIGBREAK', number>> = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGTERM: 143,
  SIGBREAK: 149,
}

/** 子の木を止めるよう頼む（待たない）。POSIX はプロセスグループに、Windows は taskkill /T で */
const signalTree = (child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void => {
  const pid = child.pid
  if (pid === undefined) {
    return
  }
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
    return
  }
  try {
    process.kill(-pid, signal)
  } catch {
    // 既に終わっている
  }
}

/** 子の木を止めて、終わるのを待つ（10 秒で終わらなければ POSIX は SIGKILL。最大 12 秒） */
export const stopChild = async (child: ChildProcess | undefined): Promise<void> => {
  if (child?.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return
  }
  const closed = new Promise<'closed'>((resolve) => {
    child.once('close', () => {
      resolve('closed')
    })
  })
  signalTree(child, 'SIGTERM')
  // 待ちのタイマーは ref しない（子が先に終わったとき、残ったタイマーでプロセスの終了を 10 秒遅らせないため）
  if ((await Promise.race([closed, sleep(10_000, 'timeout' as const, { ref: false })])) === 'timeout') {
    signalTree(child, 'SIGKILL')
    await Promise.race([closed, sleep(2000, undefined, { ref: false })])
  }
}

/**
 * 終了の経路（正常・シグナル・例外）のどれでも、実行中の子を止め、ロックを解放する。戻り値は、後始末を外す関数。
 * シグナルを受けたら、子の木を止めて終わるのを待ってから解放する（孤児の子と、次の verify:local が並行しないように）。
 * 2 回目のシグナルでは待たずに解放して終わる。
 */
const installExitHandlers = (release: () => void): (() => void) => {
  const signals = Object.keys(SIGNAL_EXIT_CODES).filter(
    (name) => name !== 'SIGBREAK' || process.platform === 'win32',
  ) as NodeJS.Signals[]
  let isStopping = false
  const onSignal = (signal: NodeJS.Signals): void => {
    const code = SIGNAL_EXIT_CODES[signal as keyof typeof SIGNAL_EXIT_CODES]
    if (isStopping) {
      release()
      process.exit(code)
    }
    isStopping = true
    console.error(`\n${signal} を受けたので、実行中のステップを止めてから、ロックを解放して終了する`)
    void (async () => {
      try {
        await stopChild(running)
      } finally {
        release()
        process.exit(code)
      }
    })()
  }
  const onException = (error: unknown): void => {
    if (running !== undefined) {
      signalTree(running, 'SIGTERM')
    }
    release()
    console.error(error)
    process.exit(3)
  }
  process.on('exit', release)
  process.on('uncaughtException', onException)
  process.on('unhandledRejection', onException)
  for (const signal of signals) {
    process.on(signal, onSignal)
  }
  return () => {
    process.off('exit', release)
    process.off('uncaughtException', onException)
    process.off('unhandledRejection', onException)
    for (const signal of signals) {
      process.off(signal, onSignal)
    }
  }
}

/**
 * ロックの待機の上限を過ぎたときの案内。ロックの持ち主がいれば、動いていないときにロックファイルを消すよう案内する。
 * ロックは空いていて、前の待機者を待っていた（ahead > 0）ときは、消すべきロックファイルは無いので、待ち行列の札を案内する（#442）
 */
export const timeoutMessage = (
  result: { readonly waitedMs: number; readonly holder: LockInfo | undefined; readonly ahead: number },
  minutes: number,
  lockPath: string,
): string => {
  if (result.holder === undefined && result.ahead > 0) {
    return (
      `ロックを ${String(minutes)} 分待っても取れなかった。前に ${String(result.ahead)} 件の待機者がいる（ロックの持ち主はいないか、読めない）\n` +
      `待機者が動いていないなら、${queueDirOf(lockPath)} の古い札を消してから実行し直す（60 秒更新されない札は自動で消える。docs/08_testing.md §5.8）`
    )
  }
  return (
    `ロックを ${String(minutes)} 分待っても取れなかった。${formatHolder(result.holder, result.waitedMs, result.ahead)}\n` +
    `持ち主が動いていないなら、${lockPath} を消してから実行し直す（docs/08_testing.md §5.8）`
  )
}

/** ロックを取る（または取らない）。取れなかったら undefined */
const takeLock = async (
  options: Options,
): Promise<
  { readonly lines: readonly string[]; readonly env: Record<string, string>; readonly release: () => void } | undefined
> => {
  const commonDir = git('rev-parse', '--path-format=absolute', '--git-common-dir') || undefined
  const lockPath = commonDir === undefined ? undefined : join(commonDir, LOCK_FILE)
  const env: Record<string, string> = {}
  let lockLine: string
  let release = (): void => {}
  let isLocked = false
  if (!needsLock(options)) {
    lockLine = 'なし（--no-lock）'
  } else if (lockPath === undefined) {
    lockLine = 'なし（Git の共通ディレクトリが分からない）'
  } else {
    const info = newLockInfo(process.cwd(), git('rev-parse', '--short', 'HEAD'))
    const minutes = options.lockTimeoutMinutes ?? LOCK_TIMEOUT_MINUTES
    const result = await acquireLock({
      path: lockPath,
      // 先に待ち始めた verify:local が先に取る（#433。08 §5.8）
      queueDir: queueDirOf(lockPath),
      info,
      timeoutMs: minutes * 60_000,
      onWait: (holder, waitedMs, ahead) => {
        console.log(`${formatHolder(holder, waitedMs, ahead)}。待機の上限は ${String(minutes)} 分（Ctrl+C で中断）`)
      },
      onStale: (holder) => {
        console.log(`持ち主が終了している古いロックを回収する: ${describeHolder(holder)}`)
      },
    })
    if (!result.ok) {
      console.error(timeoutMessage(result, minutes, lockPath))
      return undefined
    }
    release = () => {
      releaseLock(lockPath, info.token)
    }
    isLocked = true
    lockLine = `取得（待ち ${String(Math.round(result.waitedMs / 1000))}秒）`
  }
  const target = decideTargetDir(commonDir, { isLocked, noSharedTarget: options.noSharedTarget }, process.env)
  let targetLine = target.note
  if (target.dir !== undefined) {
    // 別の worktree の同じ名前の成果物を使わないよう、workspace メンバーの分を消してから共有する（08 §5.8）
    console.log(`共有の CARGO_TARGET_DIR（${target.dir}）から、workspace メンバーの成果物を消している ...`)
    const started = Date.now()
    const cleaned = cleanWorkspaceMembers(target.dir, process.cwd())
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    if (cleaned.ok) {
      env.CARGO_TARGET_DIR = target.dir
      targetLine = `${target.note}。${cleaned.note}（${seconds}秒）`
    } else {
      targetLine = `worktree の target/（共有の準備に失敗したので共有しない: ${cleaned.note}）`
    }
  }
  return { lines: [`- 排他ロック: ${lockLine}`, `- CARGO_TARGET_DIR: ${targetLine}`], env, release }
}

export const main = async (argv: readonly string[]): Promise<number> => {
  const options = parseArgs(argv)
  const mode = modeOf(options)
  const requested = options.base ?? 'origin/main'
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  // 基準・範囲・ステップを決める。--list はロックを取らないので、ここで決めて出す
  const decide = (): { readonly base: string; readonly plan: Plan | undefined; readonly all: readonly Step[] } => {
    const base = resolveBase(options.base)
    const plan = mode.kind === 'full' ? undefined : makePlan(base, git('merge-base', requested, 'HEAD') !== '')
    return { base, plan, all: buildSteps(base, mode.kind === 'changed' ? plan : undefined) }
  }
  if (options.list) {
    for (const step of decide().all) {
      console.log(`${step.name.padEnd(14)} ${step.ci.padEnd(16)} ${step.command.slice(0, 100)}`)
    }
    return 0
  }
  // ステップ名の誤り（使い方の誤り）は、ロックを待つ前に知らせる。名前は範囲によらないので、範囲はまだ決めない
  selectSteps(buildSteps(''), options.only, options.skip)
  const lock = await takeLock(options)
  if (lock === undefined) {
    return 4
  }
  const uninstall = installExitHandlers(lock.release)
  try {
    // 範囲はロックを取った後に決める（待機中のコミット・変更を反映する。PR #227 のレビュー指摘）
    const planned = readTreeState()
    const { base, plan, all } = decide()
    const scopedPart = plan === undefined ? { selected: all, scoped: [] } : scopeSteps(all, mode, plan)
    const picked = selectSteps(all, options.only, options.skip, scopedPart.scoped)
    const notes = [forcedLine(picked.forced), emptyChangeLine(mode, plan)].filter((line) => line !== undefined)
    const scriptLines = [
      scriptLine(mode, plan, scriptName(argv, process.env.npm_lifecycle_event), isPartialSelection(options)),
      ...notes,
    ]
    if (plan !== undefined && plan.isFull && mode.kind === 'changed') {
      console.log(`範囲選択: 全部を実行する（${plan.fullReasons.join('、')}）`)
    }
    return await runAll(
      all,
      picked.selected,
      picked.excluded,
      base,
      options,
      planned,
      { ...lock, lines: [...scriptLines, ...lock.lines] },
      { script: scriptName(argv, process.env.npm_lifecycle_event), mode: modeLabel(mode) },
    )
  } finally {
    lock.release()
    uninstall()
  }
}

/**
 * 成功したステップが、出力するはずのパス（`expects`）を残していなければ、失敗にする。
 * 共有の target で別の worktree の成果物を使うなどして、コマンドが成功したのに、この worktree に何も出力されない場合を見逃さない（#230）。
 */
export const checkExpected = (result: Result, exists: (path: string) => boolean): Result => {
  const expects = result.step.expects
  if (result.status !== 'pass' || expects === undefined || exists(expects)) {
    return result
  }
  return {
    ...result,
    status: 'fail',
    note: `コマンドは成功したが、出力するはずの ${expects} が無い（別の worktree の成果物を使った可能性がある。CARGO_TARGET_DIR を確かめる。docs/08_testing.md §5.8）`,
  }
}

/** 証跡の mode（full・changed・scope:<範囲>） */
export const modeLabel = (mode: Mode): string => (mode.kind === 'scope' ? `scope:${mode.scope}` : mode.kind)

/** 結果の 1 つを証跡の工程にする。ログがあれば、その内容（readLog で読む）からハッシュ・行数・結果の数値を出す */
export const stepEvidence = (result: Result, readLog: (path: string) => string | undefined): StepEvidence => {
  const text = result.logPath === undefined ? undefined : readLog(result.logPath)
  return {
    name: result.step.name,
    status: result.status,
    ...(result.reason === undefined ? {} : { reason: result.reason }),
    exit: result.exitCode ?? null,
    seconds: roundSeconds(result.seconds),
    command: result.step.command,
    ...(text === undefined || result.logPath === undefined
      ? {}
      : { log: { file: basename(result.logPath), ...digestLog(text) } }),
    metrics: text === undefined ? {} : extractMetrics(text),
  }
}

/** 要約の検証コードの行 */
export const codeLine = (evidence: Evidence): string =>
  `- 検証コード: \`${evidence.code}\`（証跡は末尾の「検証の証跡」。\`pnpm verify:check\` で照合する。docs/08_testing.md §5.6）`

const readIfExists = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

const runAll = async (
  all: readonly Step[],
  selected: readonly Step[],
  excluded: readonly Result[],
  base: string,
  options: Options,
  planned: TreeState,
  lock: { readonly lines: readonly string[]; readonly env: Record<string, string> },
  invocation: { readonly script: string; readonly mode: string },
): Promise<number> => {
  for (const line of lock.lines) {
    console.log(line.slice(2))
  }

  const logDir = process.env[LOG_DIR_ENV] ?? join('target', 'verify-local')
  mkdirSync(logDir, { recursive: true })
  const limits = machineLimits()
  console.log(`並列度の上限: ${formatLimits(limits)}`)
  const startedAll = Date.now()
  const done = new Map<string, Result>()
  // 3 つの worktree を並行して測るとき（08 §5.7）に、時刻で突き合わせられるよう、採取の全件を CSV に残す。
  // 途中で終わっても記録が残るよう、採取のたびに追記する
  const csv = createCsvLog(join(logDir, 'memory.csv'))
  const memoryTotal = totalmem()
  for (const [index, step] of selected.entries()) {
    const label = `[${String(index + 1)}/${String(selected.length)}] ${step.name}`
    const stop = abortReason(step, done, options)
    if (stop !== undefined) {
      console.log(`${label}: スキップ（${stop}）`)
      done.set(step.name, { step, status: 'skip', seconds: 0, note: stop, reason: 'aborted' })
      continue
    }
    const early = precheck(step, base)
    if (early !== undefined) {
      console.log(`${label}: ${LABELS[early.status]}（${early.note}）`)
      done.set(step.name, { step, seconds: 0, ...early })
      continue
    }
    console.log(`${label}: 実行中 ... ${step.command.slice(0, 100)}`)
    const result = checkExpected(
      await run(
        step,
        join(logDir, `${String(index + 1).padStart(2, '0')}-${step.name}.log`),
        { ...limits.env, ...lock.env },
        (sample) => {
          csv.append(step.name, sample, memoryTotal)
        },
      ),
      existsSync,
    )
    const mem = result.memory === undefined ? '' : `、メモリ ${formatStepMemory(result.memory)}`
    console.log(`${label}: ${LABELS[result.status]}（${formatDuration(result.seconds)}${mem}）`)
    done.set(step.name, result)
  }
  // 要約は実行する順（stepNames）に、外したステップも含めて並べる
  const results = all.flatMap((step) => {
    const result = done.get(step.name) ?? excluded.find((r) => r.step.name === step.name)
    return result === undefined ? [] : [result]
  })

  const now = readTreeState()
  const drift = driftLine(planned, now)
  const evidence = sealEvidence({
    version: EVIDENCE_VERSION,
    head: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    base,
    worktree: now.clean ? 'clean' : 'dirty',
    drift: drift !== undefined,
    script: invocation.script,
    mode: invocation.mode,
    scriptHash: hashScript(readFileSync(new URL(import.meta.url), 'utf8')),
    platform: process.platform,
    node: process.version,
    steps: results.map((result) => stepEvidence(result, readIfExists)),
  })
  const summaryBody = markdownSummary(results, {
    base,
    total: (Date.now() - startedAll) / 1000,
    head: now.head,
    clean: now.clean,
    limits,
    totalMemory: totalmem(),
    constrainedMemory: process.constrainedMemory(),
    extraLines: [codeLine(evidence), ...lock.lines],
    ...(drift === undefined ? {} : { drift }),
  })
  const summary = `${summaryBody}\n\n${formatEvidenceBlock(evidence)}`
  writeFileSync(join(logDir, 'summary.txt'), `${summary}\n`)
  console.log(`\n===== PR 本文に貼る要約（${join(logDir, 'summary.txt')} にも保存） =====\n\n${summary}\n`)
  const code = exitCodeOf(results, options)
  if (code !== 0) {
    console.log(
      '終了コード 1: 失敗・未導入のツール・外したステップのいずれかがある（--allow-missing-tools / --allow-partial で緩める。docs/08_testing.md §5.1）',
    )
  }
  return code
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    return error instanceof UsageError ? 2 : 3
  })
}
