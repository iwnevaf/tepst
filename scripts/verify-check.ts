// 初版: Claude Code / claude-opus-5-5 / 2026-11-12 (#221)
// 検証の検証（pnpm verify:check）。PR 本文に貼った verify:local の要約の証跡を、今のリポジトリと照合して OK / NG を出す。
// docs/08_testing.md §5.6・§6.1、ADR-0010 D11。照合の規則は scripts/verify-evidence.ts の checkEvidence。
// 終了コード: 0 = OK、1 = NG、2 = 使い方の誤り・gh が使えない、3 = 予期しないエラー。

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  checkEvidence,
  checkFullRun,
  digestLog,
  findCodeMentions,
  formatCheckResult,
  hashScript,
  parseEvidence,
  stepNamesInScript,
  planTarget,
  type CheckResult,
  type Evidence,
  type LogDigest,
} from './verify-evidence.ts'
import { stepNames } from './verify-local.ts'
import { fullPlan, loadWorkspace, planChanged, type Plan } from './verify-scope.ts'

export const USAGE = `使い方: pnpm verify:check [オプション] [< 要約のファイル]（docs/08_testing.md §5.6）
  --file <パス>    要約（PR 本文・target/verify-local/summary.txt）をファイルから読む（無ければ標準入力）
  --pr <番号>      PR 本文と最新の HEAD を gh で読む（gh pr view <番号> --json body,headRefOid）
  --head <ref>     今の HEAD とみなすコミット（既定: HEAD。--pr のときは PR の最新の HEAD）
  --base <ref>     比べる基準（既定: origin/main との分岐点）
  --logs <dir>     ログの置き場所（例: target/verify-local）。各工程のログのハッシュと行数も照合する
  --require-full   全部の検証（pnpm verify:full）の証跡であることを必須にする。記載の HEAD が今の HEAD と同じで、
                   スキップは例外の一覧のものだけ（verified タグの照合。ADR-0013 の D8・D11）
  --help           この説明を出す`

/** 使い方の誤り・環境の問題（gh が使えないなど）。終了コード 2 にする */
export class UsageError extends Error {}

export interface CheckOptions {
  readonly file: string | undefined
  readonly pr: string | undefined
  readonly head: string | undefined
  readonly base: string | undefined
  readonly logs: string | undefined
  /** 全部の検証の証跡であることを必須にする（checkFullRun） */
  readonly requireFull: boolean
  readonly help: boolean
}

export const parseCheckArgs = (argv: readonly string[]): CheckOptions => {
  const options: { -readonly [K in keyof CheckOptions]: CheckOptions[K] } = {
    file: undefined,
    pr: undefined,
    head: undefined,
    base: undefined,
    logs: undefined,
    requireFull: false,
    help: false,
  }
  const valued = { '--file': 'file', '--pr': 'pr', '--head': 'head', '--base': 'base', '--logs': 'logs' } as const
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    if (arg === '--require-full') {
      options.requireFull = true
      continue
    }
    if (!Object.hasOwn(valued, arg)) {
      throw new UsageError(`未知の引数です: ${arg}`)
    }
    const value = argv[index + 1]
    if (value === undefined || value === '' || value.startsWith('--')) {
      throw new UsageError(`${arg} には値が要る`)
    }
    options[valued[arg as keyof typeof valued]] = value
    index += 1
  }
  if (options.pr !== undefined && !/^\d+$/.test(options.pr)) {
    throw new UsageError('--pr には PR の番号が要る')
  }
  if (options.pr !== undefined && options.file !== undefined) {
    throw new UsageError('--pr と --file は 1 つだけ指定する')
  }
  return options
}

/**
 * コマンドを実行する。isRaw でなければ、出力の前後の空白を落とす。
 * 起動できない（ENOENT など）ときは stdout が null になるので、失敗として扱い、理由を err に入れる。
 */
export const run = (
  command: string,
  args: readonly string[],
  isRaw = false,
): { readonly ok: boolean; readonly out: string; readonly err: string } => {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.error !== undefined) {
    return { ok: false, out: '', err: result.error.message }
  }
  return { ok: result.status === 0, out: isRaw ? result.stdout : result.stdout.trim(), err: result.stderr.trim() }
}

const git = (...args: string[]): string | undefined => {
  const result = run('git', args)
  return result.ok ? result.out : undefined
}

/** 基準から to までの、コミット済みの変更（照合する人の作業ツリーの変更は入れない） */
const diffNames = (from: string, to: string, isSymmetric: boolean): readonly string[] | undefined => {
  const range = isSymmetric ? `${from}...${to}` : `${from}..${to}`
  const out = git('diff', '--name-only', '--no-renames', '-z', range)
  return out?.split('\0').filter((file) => file !== '')
}

/** 要約の本文と、今の HEAD の ref を読む */
const readInput = (options: CheckOptions): { readonly text: string; readonly headRef: string } => {
  if (options.pr !== undefined) {
    const result = run('gh', ['pr', 'view', options.pr, '--json', 'body,headRefOid'])
    if (!result.ok) {
      throw new UsageError(
        `gh pr view ${options.pr} が失敗した（${result.err || '理由不明'}）。gh の導入・認証と PR の番号を確かめる。` +
          'gh が使えないときは、PR 本文をファイルに保存して --file <ファイル> --head <PR の最新の HEAD> で照合する（docs/08_testing.md §6.1）',
      )
    }
    const data = JSON.parse(result.out) as { body?: unknown; headRefOid?: unknown }
    const body = typeof data.body === 'string' ? data.body : ''
    const headRefOid = typeof data.headRefOid === 'string' ? data.headRefOid : 'HEAD'
    return { text: body, headRef: options.head ?? headRefOid }
  }
  if (options.file !== undefined) {
    return { text: readFileSync(options.file, 'utf8'), headRef: options.head ?? 'HEAD' }
  }
  if (process.stdin.isTTY) {
    throw new UsageError('要約を標準入力・--file・--pr のどれかで渡す（--help）')
  }
  return { text: readFileSync(0, 'utf8'), headRef: options.head ?? 'HEAD' }
}

/**
 * 必要な工程を決める計画。差分の終わりは planTarget で決める（記載の HEAD の後が説明の Markdown だけなら記載の HEAD）。
 * 判定できないときは、verify:local と同じく全部にする。
 */
const makePlan = (
  evidence: Evidence,
  currentHead: string,
  baseRef: string,
  base: string | undefined,
  changedSince: readonly string[] | undefined,
): Plan => {
  if (base === undefined) {
    return fullPlan(`基準（${baseRef}）との分岐点が分からない`)
  }
  const files = diffNames(base, planTarget(evidence.head, currentHead, changedSince), true)
  const workspace = loadWorkspace(process.cwd())
  if (files === undefined || workspace === undefined) {
    return fullPlan('範囲を判定できない（git diff・cargo metadata・pnpm ls のどれかが失敗した）')
  }
  return planChanged(files, workspace)
}

const readLogs = (dir: string, evidence: Evidence): ReadonlyMap<string, LogDigest | undefined> =>
  new Map(
    evidence.steps.flatMap((step) => {
      if (step.log === undefined) {
        return []
      }
      const path = join(dir, step.log.file)
      return [[step.log.file, existsSync(path) ? digestLog(readFileSync(path, 'utf8')) : undefined] as const]
    }),
  )

/** 照合の結果。証跡が読めなければ evidence は undefined で、理由を error に入れる */
export type SummaryCheck =
  | { readonly evidence: Evidence; readonly currentHead: string; readonly result: CheckResult }
  | { readonly evidence: undefined; readonly error: string }

/**
 * 要約の本文を、今のリポジトリと照合する（verify:check と verify:tag が使う）。
 * headRef は今の HEAD とみなす ref で、手元に無ければ UsageError にする。
 * requireFull なら、全部の検証の証跡であること（checkFullRun）も確かめる。
 */
export const checkSummary = (
  text: string,
  headRef: string,
  options: Pick<CheckOptions, 'base' | 'logs' | 'requireFull'>,
): SummaryCheck => {
  const parsed = parseEvidence(text)
  if (!parsed.ok) {
    return { evidence: undefined, error: parsed.error }
  }
  const evidence = parsed.evidence
  const currentHead = git('rev-parse', '--verify', `${headRef}^{commit}`)
  const worktreeHead = git('rev-parse', 'HEAD')
  if (currentHead === undefined) {
    throw new UsageError(`今の HEAD（${headRef}）が手元に無い（git fetch で PR のブランチを取ってくる）`)
  }
  const hasCommit = git('cat-file', '-e', `${evidence.head}^{commit}`) !== undefined
  const actualTree = hasCommit ? git('rev-parse', `${evidence.head}^{tree}`) : undefined
  const shown = hasCommit ? run('git', ['show', `${evidence.head}:scripts/verify-local.ts`], true) : undefined
  const isAncestor = hasCommit && run('git', ['merge-base', '--is-ancestor', evidence.head, currentHead]).ok
  const changedSince = isAncestor ? diffNames(evidence.head, currentHead, false) : undefined
  const baseRef = options.base ?? 'origin/main'
  const mergeBase = git('merge-base', baseRef, currentHead) || undefined
  const commitsSince = isAncestor ? Number(git('rev-list', '--count', `${evidence.head}..${currentHead}`)) : Number.NaN
  const result = checkEvidence(evidence, {
    currentHead,
    actualTree,
    scriptHashAtHead: shown?.ok === true ? hashScript(shown.out) : undefined,
    isAncestor,
    changedSince,
    plan: makePlan(evidence, currentHead, baseRef, mergeBase, changedSince),
    stepNames: stepNames(),
    ...(shown?.ok === true ? { stepNamesAtHead: stepNamesInScript(shown.out, stepNames()) } : {}),
    ...(mergeBase === undefined
      ? {}
      : {
          mergeBase,
          isBaseCovering: run('git', ['merge-base', '--is-ancestor', evidence.base, mergeBase]).ok,
        }),
    ...(Number.isInteger(commitsSince) ? { commitsSince } : {}),
    ...(worktreeHead === undefined ? {} : { worktreeHead }),
    mentionedCodes: findCodeMentions(text),
    ...(options.logs === undefined ? {} : { logs: readLogs(options.logs, evidence) }),
  })
  if (!options.requireFull) {
    return { evidence, currentHead, result }
  }
  const problems = [...result.problems, ...checkFullRun(evidence, { currentHead, stepNames: stepNames() })]
  return { evidence, currentHead, result: { ...result, ok: problems.length === 0, problems } }
}

export const main = (argv: readonly string[]): number => {
  const options = parseCheckArgs(argv)
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  const input = readInput(options)
  const checked = checkSummary(input.text, input.headRef, options)
  if (checked.evidence === undefined) {
    console.log(`verify:check: NG\n- NG: ${checked.error}`)
    return 1
  }
  console.log(formatCheckResult(checked.evidence, checked.result))
  return checked.result.ok ? 0 : 1
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = error instanceof UsageError ? 2 : 3
  }
}
