// 初版: Claude Code / Opus 5.5 / 2026-12-06 (#563)
// 全部の検証（pnpm verify:full）が通ったコミットに、要約の全文（検証の証跡を含む）をメッセージにした注釈付きタグ
// verified/<YYYY-MM-DD> を付ける（pnpm verify:tag）。ADR-0012 の D5、ADR-0013 の D8・D11、docs/08_testing.md §5.3・§5.6。
// タグは push しない（push は iwnevaf か、iwnevaf が指示したエージェントが行う）。
// 終了コード: 0 = タグを付けた（--dry-run なら条件を満たす）、1 = 条件を満たさない、2 = 使い方の誤り、3 = 予期しないエラー。

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { checkSummary, run, UsageError } from './verify-check.ts'
import { formatCheckResult } from './verify-evidence.ts'

export const USAGE = `使い方: pnpm verify:tag [オプション]（docs/08_testing.md §5.3）
  pnpm verify:full の直後に、同じ作業ツリーで実行する。先に git fetch origin --tags で origin/main とタグを最新にする。
  --file <パス>          要約を読むファイル（既定: target/verify-local/summary.txt）
  --logs <dir>           ログの置き場所（既定: 要約と同じディレクトリ）。各工程のログのハッシュと行数も照合する
  --date <YYYY-MM-DD>    タグの日付（既定: 日本時間の今日の日付）
  --dry-run              条件を確かめるだけで、タグを付けない
  --help                 この説明を出す`

export interface TagOptions {
  readonly file: string
  readonly logs: string | undefined
  readonly date: string | undefined
  readonly dryRun: boolean
  readonly help: boolean
}

const DEFAULT_SUMMARY = join('target', 'verify-local', 'summary.txt')

export const parseTagArgs = (argv: readonly string[]): TagOptions => {
  const options: { -readonly [K in keyof TagOptions]: TagOptions[K] } = {
    file: DEFAULT_SUMMARY,
    logs: undefined,
    date: undefined,
    dryRun: false,
    help: false,
  }
  const valued = { '--file': 'file', '--logs': 'logs', '--date': 'date' } as const
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    if (arg === '--dry-run') {
      options.dryRun = true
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
  if (options.date !== undefined && !isValidDate(options.date)) {
    throw new UsageError('--date は実在する日付を YYYY-MM-DD の形で書く')
  }
  return options
}

/** YYYY-MM-DD の形で、実在する日付か（2026-13-45・2026-02-30 などを拒む） */
export const isValidDate = (text: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (match === null) {
    return false
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** タグの日付のタイムゾーン。開発の記録の日付（日本時間）にそろえ、実行環境のタイムゾーンに左右されないようにする */
export const TAG_TIME_ZONE = 'Asia/Tokyo'

/** 日本時間での日付（YYYY-MM-DD） */
export const tagDate = (now: Date): string =>
  // en-CA の書式は YYYY-MM-DD
  new Intl.DateTimeFormat('en-CA', {
    timeZone: TAG_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)

/**
 * 付けるタグの名前。その日の最初は verified/<日付>、2 回目からは verified/<日付>.2・.3 …（ADR-0012 の D5）。
 * existing は手元にあるタグの名前。
 */
export const nextTagName = (date: string, existing: readonly string[]): string => {
  const base = `verified/${date}`
  if (!existing.includes(base)) {
    return base
  }
  let index = 2
  while (existing.includes(`${base}.${String(index)}`)) {
    index += 1
  }
  return `${base}.${String(index)}`
}

const git = (...args: string[]): string | undefined => {
  const result = run('git', args)
  return result.ok ? result.out : undefined
}

const short = (sha: string): string => sha.slice(0, 7)

export const main = (argv: readonly string[], now: Date = new Date()): number => {
  const options = parseTagArgs(argv)
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  if (!existsSync(options.file)) {
    console.log(`verify:tag: NG\n- NG: 要約（${options.file}）が無い。先に pnpm verify:full を実行する`)
    return 1
  }
  const text = readFileSync(options.file, 'utf8')
  const head = git('rev-parse', '--verify', 'HEAD^{commit}')
  if (head === undefined) {
    throw new UsageError('HEAD が読めない（Git のリポジトリの中で実行する）')
  }
  const checked = checkSummary(text, head, {
    base: undefined,
    logs: options.logs ?? dirname(options.file),
    requireFull: true,
  })
  if (checked.evidence === undefined) {
    console.log(`verify:tag: NG\n- NG: ${checked.error}`)
    return 1
  }
  const evidence = checked.evidence
  // タグを付ける条件のうち、verify:check --require-full に無いもの: 記載の HEAD が origin/main と同じ（ADR-0013 の D11）
  const problems: string[] = []
  const originMain = git('rev-parse', '--verify', 'origin/main^{commit}')
  if (originMain === undefined) {
    problems.push('origin/main が手元に無い（git fetch origin main）')
  } else if (originMain !== evidence.head) {
    problems.push(
      `記載の HEAD（${short(evidence.head)}）が origin/main（${short(originMain)}）と違う。main の最新のコミットで、git fetch の後に pnpm verify:full を実行する`,
    )
  }
  console.log(formatCheckResult(evidence, checked.result))
  const allProblems = [...checked.result.problems, ...problems]
  if (allProblems.length > 0) {
    console.log(
      [
        'verify:tag: NG（タグを付けない）',
        ...problems.map((problem) => `- NG: ${problem}`),
        checked.result.ok ? '' : '- 上の verify:check の NG を参照',
      ]
        .filter((line) => line !== '')
        .join('\n'),
    )
    return 1
  }
  // 同じコミットに付けた verified タグがあれば知らせる（付けることは止めない。全部の検証をやり直した記録になる）
  const already = (git('tag', '--points-at', evidence.head, '--list', 'verified/*') ?? '')
    .split('\n')
    .filter((name) => name !== '')
  if (already.length > 0) {
    console.log(`- 注記: このコミットには、すでにタグ ${already.join('・')} がある`)
  }
  const date = options.date ?? tagDate(now)
  const existing = (git('tag', '--list', `verified/${date}`, `verified/${date}.*`) ?? '')
    .split('\n')
    .filter((name) => name !== '')
  const name = nextTagName(date, existing)
  if (options.dryRun) {
    console.log(`verify:tag: OK（--dry-run。付けるなら ${name} を ${short(evidence.head)} に付ける）`)
    return 0
  }
  // 要約をそのままメッセージにする（--cleanup=verbatim で、# で始まる行や空白を落とさない）
  const tagged = spawnSync('git', ['tag', '--annotate', '--cleanup=verbatim', '--file=-', name, evidence.head], {
    input: text,
    encoding: 'utf8',
  })
  if (tagged.error !== undefined || tagged.status !== 0) {
    console.log(
      `verify:tag: NG\n- NG: git tag が失敗した（${tagged.error?.message ?? (tagged.stderr.trim() || '理由不明')}）`,
    )
    return 1
  }
  console.log(
    [
      `verify:tag: OK。タグ ${name} を ${short(evidence.head)} に付けた（push はしていない）`,
      `- 照合: git cat-file tag ${name} | sed '1,/^$/d' | pnpm verify:check --require-full --head ${evidence.head}`,
      `- push（iwnevaf か、iwnevaf が指示したエージェントが行う）: git push origin ${name}`,
    ].join('\n'),
  )
  return 0
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = error instanceof UsageError ? 2 : 3
  }
}
