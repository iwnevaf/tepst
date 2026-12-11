// 初版: Claude Code / claude-opus-5-5 / 2026-11-12 (#221)
// verify:local の検証の証跡と、その照合（pnpm verify:check）の純粋な部分。docs/08_testing.md §5.6、ADR-0010 D11。
// 目的は、実行していない検証を「実行した」と PR 本文に書くこと（ハルシネーション）の防止で、悪意のある偽造の防止ではない。
// そのため、秘密鍵・署名（HMAC）は使わない。検証コードは、記載した内容の SHA-256 の先頭である（誰でも再計算できる）。
// Git・ファイルを読む部分は scripts/verify-check.ts（照合）と scripts/verify-local.ts（証跡の作成）に置く。

import { createHash } from 'node:crypto'

import { isProse, isRequired, type Plan } from './verify-scope.ts'

/** 証跡の形式の版。形を変えたら上げ、verify:check は知らない版を NG にする */
export const EVIDENCE_VERSION = 1

/** 証跡のコードブロックの info string（PR 本文から探す目印） */
const EVIDENCE_FENCE = 'json verify-evidence'

/** ハッシュの先頭の桁数 */
const LOG_HASH_LENGTH = 12
const CODE_LENGTH = 16

type EvidenceStatus = 'pass' | 'fail' | 'skip'

/** 工程ごとの証跡 */
export interface StepEvidence {
  readonly name: string
  readonly status: EvidenceStatus
  /** スキップの理由（verify-local.ts の SkipReason）。スキップのときだけ */
  readonly reason?: string
  /** 終了コード。実行しなかった工程は null */
  readonly exit: number | null
  /** 所要時間（秒、小数 1 桁） */
  readonly seconds: number
  readonly command: string
  /** ログ（target/verify-local/ の中のファイル名・内容のハッシュの先頭・行数）。実行しなかった工程には無い */
  readonly log?: LogDigest & { readonly file: string }
  /** ログから読み取った結果の数値（テストの通過件数など。extractMetrics） */
  readonly metrics: Readonly<Record<string, number>>
}

export interface LogDigest {
  readonly hash: string
  readonly lines: number
}

/** 証跡の全体 */
export interface Evidence {
  readonly version: number
  /** HEAD のコミット SHA（40 桁） */
  readonly head: string
  /** HEAD^{tree} */
  readonly tree: string
  /** 基準（origin/main との分岐点） */
  readonly base: string
  /** 要約を作る時点の作業ツリー */
  readonly worktree: 'clean' | 'dirty'
  /** 範囲を決めた時点から要約を作る時点までに、HEAD か作業ツリーの状態が変わったか（verify-local.ts の driftLine） */
  readonly drift: boolean
  /** 起動したスクリプトの名前（例: pnpm verify:changed） */
  readonly script: string
  /** 範囲: full・changed・scope:<範囲> */
  readonly mode: string
  /** scripts/verify-local.ts の内容のハッシュの先頭（改行を LF にそろえる） */
  readonly scriptHash: string
  readonly platform: string
  readonly node: string
  readonly steps: readonly StepEvidence[]
  /** 上の全部から計算した検証コード（computeCode） */
  readonly code: string
}

/** SHA-256（16 進）。改行を LF にそろえる（Windows の autocrlf で値が変わらないように） */
const hashText = (text: string): string => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex')

/** ログのハッシュの先頭と行数（末尾の改行は行に数えない） */
export const digestLog = (text: string): LogDigest => {
  const normalized = text.replaceAll('\r\n', '\n')
  const body = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  return {
    hash: hashText(normalized).slice(0, LOG_HASH_LENGTH),
    lines: body === '' ? 0 : body.split('\n').length,
  }
}

/** スクリプトのハッシュの先頭（証跡の scriptHash） */
export const hashScript = (text: string): string => hashText(text).slice(0, LOG_HASH_LENGTH)

const sum = (values: readonly number[]): number | undefined =>
  values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0)

const numbers = (text: string, pattern: RegExp, group = 1): readonly number[] =>
  [...text.matchAll(pattern)].map((match) => Number(match[group]))

/**
 * ログから結果の数値を読み取る。実際に実行しないと出ない値である（08 §5.6）。
 * どの工程のログにも全部の規則を当て、出てきたものだけを返す（工程の名前に依存させない）。
 * - cargo test: `test result: ok. N passed; M failed; K ignored` の合計と、その行の数（テストのバイナリの数）
 * - Vitest: `Tests  N passed (M)` の合計（pnpm -r で複数のパッケージがあれば足す）
 * - node --test: `ℹ tests N`・`ℹ pass N`・`ℹ fail N`（TAP の `# tests N` も）
 * - cargo のビルド: `Finished` があれば、`Compiling`・`Checking` の行の数（キャッシュが効くと 0）
 * - markdownlint-cli2: 対象ファイル数とエラー数。lychee: リンクの総数・成功・エラー
 * - commitlint: 調べたコミットの数（`found N problems` の行の数）と問題の数。gitleaks: 調べたコミットの数と漏洩の数
 * - pnpm -r: 対象のパッケージ数（`Scope: N of M workspace projects`）
 * - check:release-bundle: 検査したビルド（Tauri・Electron）の数（`OK（<名前>）: 本番ビルドに…` の行の数）
 */
export const extractMetrics = (raw: string): Record<string, number> => {
  const text = raw.replaceAll('\r\n', '\n')
  const metrics: Record<string, number | undefined> = {}
  const cargoTests = [...text.matchAll(/test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/g)]
  if (cargoTests.length > 0) {
    metrics.cargoTestPassed = sum(cargoTests.map((m) => Number(m[1])))
    metrics.cargoTestFailed = sum(cargoTests.map((m) => Number(m[2])))
    metrics.cargoTestIgnored = sum(cargoTests.map((m) => Number(m[3])))
    metrics.cargoTestBinaries = cargoTests.length
  }
  const vitest = [...text.matchAll(/\bTests {2,}([^\n(]*)\((\d+)\)/g)].filter((m) =>
    /\d+ (?:passed|failed)/.test(m[1] ?? ''),
  )
  if (vitest.length > 0) {
    metrics.vitestPassed = sum(vitest.flatMap((m) => numbers(m[1] ?? '', /(\d+) passed/g))) ?? 0
    metrics.vitestFailed = sum(vitest.flatMap((m) => numbers(m[1] ?? '', /(\d+) failed/g))) ?? 0
    metrics.vitestTotal = sum(vitest.map((m) => Number(m[2])))
    metrics.vitestRuns = vitest.length
  }
  for (const [key, name] of [
    ['nodeTests', 'tests'],
    ['nodePass', 'pass'],
    ['nodeFail', 'fail'],
  ] as const) {
    metrics[key] = sum(numbers(text, new RegExp(String.raw`^(?:ℹ|#) ${name} (\d+)$`, 'gm')))
  }
  if (/^\s*Finished /m.test(text)) {
    metrics.cargoUnits = [...text.matchAll(/^\s*(?:Compiling|Checking) \S+ v/gm)].length
  }
  metrics.markdownlintFiles = sum(numbers(text, /Linting: (\d+) file/g))
  // markdownlint-cli2 は `Summary: 0 issues in 0 files`（v0.24）。古い版の `Summary: 0 error(s)` も読む
  metrics.markdownlintErrors = sum(numbers(text, /^Summary: (\d+) (?:issues?|errors?)\b/gm))
  const lycheeTotal = sum(numbers(text, /(\d+) Total\b/g))
  if (lycheeTotal !== undefined) {
    metrics.lycheeTotal = lycheeTotal
    metrics.lycheeOk = sum(numbers(text, /(\d+) OK\b/g))
    metrics.lycheeErrors = sum(numbers(text, /(\d+) Errors?\b/g))
  }
  // commitlint --verbose は、コミットごとに `✔   found 0 problems, 0 warnings`（問題があれば ✖ / ⚠）を 1 行出す。
  // 行頭の記号で絞るのは、コミットメッセージの本文（`--- input ---` の後に出る）の文字列に当たらないようにするため
  const commitlint = numbers(text, /^[✔✖⚠]\s+found (\d+) problems?/gm)
  if (commitlint.length > 0) {
    metrics.commitlintCommits = commitlint.length
    metrics.commitlintProblems = sum(commitlint)
  }
  metrics.gitleaksCommits = sum(numbers(text, /(\d+) commits? scanned/g))
  if (/no leaks found/.test(text)) {
    metrics.gitleaksLeaks = 0
  } else {
    metrics.gitleaksLeaks = sum(numbers(text, /leaks found: (\d+)/g))
  }
  metrics.pnpmProjects = sum(numbers(text, /Scope: (?:all )?(\d+)(?: of \d+)? workspace projects/g))
  // check:release-bundle は、検査したビルドごとに `OK（tauri）: 本番ビルドに…` を 1 行出す（scripts/verify-release-bundle.ts。#327）
  const releaseBundle = [...text.matchAll(/^OK（[^）\n]+）: 本番ビルドに開発版だけの項目は含まれず/gm)].length
  if (releaseBundle > 0) {
    metrics.releaseBundleTargets = releaseBundle
  }
  return Object.fromEntries(
    Object.entries(metrics).filter((entry): entry is [string, number] => entry[1] !== undefined),
  )
}

/** キーの比較（コードポイント順。ロケールに依存させない） */
const compareKeys = (a: string, b: string): number => {
  if (a === b) {
    return 0
  }
  return a < b ? -1 : 1
}

/** キーを辞書順に並べた JSON（検証コードの計算に使う。記載の空白・キーの順に左右されない） */
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .toSorted(([a], [b]) => compareKeys(a, b))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** 検証コード: code を除いた証跡の、キーを並べた JSON の SHA-256 の先頭 */
export const computeCode = (evidence: Omit<Evidence, 'code'>): string =>
  hashText(canonicalJson({ ...evidence, code: undefined })).slice(0, CODE_LENGTH)

/** 検証コードを付けて、証跡を完成させる */
export const sealEvidence = (body: Omit<Evidence, 'code'>): Evidence => ({ ...body, code: computeCode(body) })

/** 所要時間を小数 1 桁にする（JSON を往復しても同じ値になる） */
export const roundSeconds = (seconds: number): number => Math.round(seconds * 10) / 10

/**
 * PR 本文に貼る証跡のブロック。折りたたみの中の、info string が `json verify-evidence` のコードブロックである。
 * 工程は 1 行に 1 つにして、読みやすくする（中身は普通の JSON）。
 */
export const formatEvidenceBlock = (evidence: Evidence): string => {
  const { steps, code, ...head } = evidence
  const json = [
    '{',
    ...Object.entries(head).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`),
    '  "steps": [',
    steps.map((step) => `    ${JSON.stringify(step)}`).join(',\n'),
    '  ],',
    `  "code": ${JSON.stringify(code)}`,
    '}',
  ]
  return [
    '<details>',
    `<summary>検証の証跡（検証コード: <code>${code}</code>。<code>pnpm verify:check</code> で照合する。docs/08_testing.md §5.6）</summary>`,
    '',
    `\`\`\`${EVIDENCE_FENCE}`,
    ...json,
    '```',
    '',
    '</details>',
  ].join('\n')
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const isStepEvidence = (value: unknown): value is StepEvidence => {
  if (!isRecord(value)) {
    return false
  }
  const { name, status, reason, exit, seconds, command, log, metrics } = value
  const isLog =
    log === undefined ||
    (isRecord(log) && typeof log.file === 'string' && typeof log.hash === 'string' && typeof log.lines === 'number')
  return (
    typeof name === 'string' &&
    (status === 'pass' || status === 'fail' || status === 'skip') &&
    (reason === undefined || typeof reason === 'string') &&
    (exit === null || typeof exit === 'number') &&
    typeof seconds === 'number' &&
    typeof command === 'string' &&
    isLog &&
    isRecord(metrics) &&
    Object.values(metrics).every((n) => typeof n === 'number')
  )
}

const STRING_FIELDS = ['head', 'tree', 'base', 'script', 'mode', 'scriptHash', 'platform', 'node', 'code'] as const

const isEvidence = (value: unknown): value is Evidence =>
  isRecord(value) &&
  typeof value.version === 'number' &&
  STRING_FIELDS.every((key) => typeof value[key] === 'string') &&
  (value.worktree === 'clean' || value.worktree === 'dirty') &&
  typeof value.drift === 'boolean' &&
  Array.isArray(value.steps) &&
  value.steps.every((step) => isStepEvidence(step))

export type ParseResult =
  { readonly ok: true; readonly evidence: Evidence } | { readonly ok: false; readonly error: string }

/** PR 本文（または要約）から証跡を取り出す。ブロックは 1 つだけであること */
export const parseEvidence = (text: string): ParseResult => {
  const normalized = text.replaceAll('\r\n', '\n')
  const blocks = [...normalized.matchAll(new RegExp(String.raw`^\`\`\`${EVIDENCE_FENCE}\n([\s\S]*?)\n\`\`\`$`, 'gm'))]
  if (blocks.length === 0) {
    return { ok: false, error: `証跡（\`\`\`${EVIDENCE_FENCE} のブロック）が無い。verify:local の要約をそのまま貼る` }
  }
  if (blocks.length > 1) {
    return { ok: false, error: `証跡のブロックが ${String(blocks.length)} 個ある。最後に実行した 1 つだけを貼る` }
  }
  let value: unknown
  try {
    value = JSON.parse(blocks[0]?.[1] ?? '')
  } catch (error) {
    return { ok: false, error: `証跡の JSON が読めない（${error instanceof Error ? error.message : String(error)}）` }
  }
  if (!isEvidence(value)) {
    return { ok: false, error: '証跡の形が違う（項目が足りない・型が違う）' }
  }
  return { ok: true, evidence: value }
}

/** 本文に書かれた検証コード（要約の「検証コード」の行と、証跡の折りたたみの見出し） */
export const findCodeMentions = (text: string): readonly string[] =>
  [...text.matchAll(/検証コード: (?:`([0-9a-f]+)`|<code>([0-9a-f]+)<\/code>)/g)].map(
    (match) => match[1] ?? match[2] ?? '',
  )

/**
 * 必要な工程を決める差分の終わり。記載の HEAD の後の変更が説明の Markdown だけなら、記載の HEAD までにする
 * （再検証が要らない変更で、必要な工程（lychee など）を増やさない。ADR-0010 D2）。それ以外は今の HEAD。
 */
export const planTarget = (
  evidenceHead: string,
  currentHead: string,
  changedSince: readonly string[] | undefined,
): string =>
  evidenceHead !== currentHead && changedSince !== undefined && changedSince.every((file) => isProse(file))
    ? evidenceHead
    : currentHead

/**
 * 工程のコマンドが、計画の crate・パッケージを覆っているか。
 * clippy・test-rust は `--workspace` か、計画の crate を全部 `-p` で並べていること。
 * typecheck・test-ts は `--filter` が無い（全部）か、計画のパッケージを全部 `--filter` で並べていること。
 * 計画が全部（isFull）なら、絞っていないこと。
 */
export const coversTargets = (name: string, command: string, plan: Plan): boolean => {
  const tokens = command.split(/\s+/)
  if (name === 'clippy' || name === 'test-rust') {
    if (tokens.includes('--workspace')) {
      return true
    }
    return !plan.isFull && plan.crates.every((crate) => tokens.some((t, i) => t === '-p' && tokens[i + 1] === crate))
  }
  if (name === 'typecheck' || name === 'test-ts') {
    if (!tokens.includes('--filter')) {
      return true
    }
    return !plan.isFull && plan.packages.every((pkg) => command.includes(`--filter "${pkg}"`))
  }
  return true
}

/** 照合に使う、今のリポジトリの状態（scripts/verify-check.ts が Git から読む） */
export interface CheckContext {
  /** 今の HEAD（PR の最新の HEAD）の 40 桁の SHA */
  readonly currentHead: string
  /** 証跡の HEAD の実際のツリー。そのコミットが手元に無ければ undefined */
  readonly actualTree: string | undefined
  /** 証跡の HEAD の scripts/verify-local.ts のハッシュの先頭。読めなければ undefined */
  readonly scriptHashAtHead: string | undefined
  /** 証跡の HEAD が今の HEAD の祖先か（同じなら true） */
  readonly isAncestor: boolean
  /** 証跡の HEAD から今の HEAD までに変わったファイル。祖先でないなどで分からなければ undefined */
  readonly changedSince: readonly string[] | undefined
  /** 必要な工程を決める計画（verify-scope.ts の planChanged。判定できなければ fullPlan） */
  readonly plan: Plan
  /** verify-local.ts の全部の工程の名前（順番どおり） */
  readonly stepNames: readonly string[]
  /** --logs で渡したとき、ログのファイル名ごとの実際のハッシュと行数（ファイルが無ければ undefined） */
  readonly logs?: ReadonlyMap<string, LogDigest | undefined>
  /** 基準（origin/main）と今の HEAD の分岐点。分からなければ undefined（記載の基準を確かめられない） */
  readonly mergeBase?: string | undefined
  /** 記載の基準が、分岐点と同じか、その祖先か（調べるコミットの範囲が PR の全部を含むか） */
  readonly isBaseCovering?: boolean | undefined
  /** 記載の HEAD から今の HEAD までのコミットの数 */
  readonly commitsSince?: number
  /** 照合した作業ツリーの HEAD（範囲の計画に使う cargo metadata・pnpm ls を読んだ場所） */
  readonly worktreeHead?: string
  /** 本文に書かれた検証コード（findCodeMentions）。渡さなければ照合しない */
  readonly mentionedCodes?: readonly string[]
  /**
   * 記載の HEAD の verify-local.ts が知っている工程の名前（stepNamesInScript）。読めなければ undefined（全部を知っているとみなす）。
   * 後から足した工程（STEPS_ADDED_LATER）のうち、証跡を作ったスクリプトが知らないものは、証跡に無くても NG にせず注記にする
   * （#531 のレビュー should 1）
   */
  readonly stepNamesAtHead?: readonly string[]
}

/**
 * 後から足した工程（証跡と verify:check を入れた #221 の後に足したもの）。工程を足す前の main から分かれた PR の証跡には無いので、
 * 記載の HEAD の verify-local.ts が知らないときに限り、要求しない（#531 のレビュー should 1）。
 * 免除はこの一覧の工程だけに効く。既存の工程は、記載の HEAD のスクリプトの書き方によらず、従来どおり要求する。
 * 工程を足すときは、ここにも足す（足し忘れても、工程を足す前の PR が誤って NG になるだけで、安全な側に倒れる）。
 */
export const STEPS_ADDED_LATER: readonly string[] = ['release-bundle', 'privacy']

/**
 * verify-local.ts の本文から、そのスクリプトが知っている工程の名前を読む。今の工程の名前（names）のうち、
 * 引用符（`'`・`"`・`` ` ``）で囲んだ形で本文に現れるものを返す（定義の書き方・空白・定数への移し替えに左右されないよう、広めに読む）。
 * 広めに読むと「知っている」側に倒れるので、免除が効かず要求する側（安全な側）になる。
 */
export const stepNamesInScript = (script: string, names: readonly string[]): readonly string[] =>
  names.filter((name) => ["'", '"', '`'].some((quote) => script.includes(`${quote}${name}${quote}`)))

export interface CheckResult {
  readonly ok: boolean
  /** NG の理由 */
  readonly problems: readonly string[]
  /** OK でも知らせること */
  readonly notes: readonly string[]
}

const short = (sha: string): string => sha.slice(0, 7)

/**
 * 証跡を照合する（08 §5.6）。確かめるのは次のとおり。
 * 1. 検証コードが、記載された内容から再計算した値と一致する（書き写し・手書きの誤り）。
 * 2. 記載の HEAD のツリーと verify-local.ts のハッシュが、実際のものと一致する。作業ツリーに未コミットの変更が無く、
 *    実行中に HEAD・作業ツリーが変わっていない。
 * 3. 記載の HEAD が今の HEAD と一致する。違うなら、今の HEAD の祖先で、その後の変更が説明の Markdown だけである（ADR-0010 D2）。
 * 4. 計画で必要な工程が、すべて成功している（対象がないだけのスキップは可）。cargo・pnpm の対象が計画を覆っている。
 *    失敗した工程が無く、成功の工程の終了コードが 0 である。工程の名前に重複・知らないものが無く、実行した工程にログがある。
 *    後から足した工程（STEPS_ADDED_LATER）のうち、記載の HEAD の verify-local.ts が知らないものは、証跡に無くても要求しない
 *    （注記にする。#531 のレビュー）。
 * 5. 記載の基準が分岐点と同じか、その祖先である（--base で狭めていない）。--no-lock で実行していない。
 *    本文の検証コードの行が、証跡の検証コードと一致する。
 */
export const checkEvidence = (evidence: Evidence, context: CheckContext): CheckResult => {
  const problems: string[] = []
  const notes: string[] = []
  if (evidence.version !== EVIDENCE_VERSION) {
    problems.push(
      `証跡の版（${String(evidence.version)}）を知らない（この verify:check は ${String(EVIDENCE_VERSION)}）`,
    )
  }
  const expected = computeCode(evidence)
  if (evidence.code !== expected) {
    problems.push(
      `検証コードが合わない（記載 ${evidence.code}、記載の内容から計算すると ${expected}）。証跡を書き換えていないか`,
    )
  }

  // 2. 記載の HEAD の実体
  if (context.actualTree === undefined) {
    problems.push(
      `記載の HEAD（${short(evidence.head)}）のコミットが手元に無い（git fetch で PR のブランチを取ってくる。無いなら存在しないコミット）`,
    )
  } else if (context.actualTree !== evidence.tree) {
    problems.push(
      `記載のツリー（${short(evidence.tree)}）が、記載の HEAD の実際のツリー（${short(context.actualTree)}）と違う`,
    )
  }
  if (context.actualTree !== undefined && context.scriptHashAtHead !== evidence.scriptHash) {
    problems.push(
      `記載の verify-local.ts のハッシュ（${evidence.scriptHash}）が、記載の HEAD のもの（${context.scriptHashAtHead ?? '読めない'}）と違う（変更したスクリプトで実行した）`,
    )
  }
  if (evidence.worktree !== 'clean') {
    problems.push('作業ツリーに未コミットの変更がある状態で実行した（コミットしてから実行し直す）')
  }
  if (evidence.drift) {
    problems.push('実行中に HEAD か作業ツリーが変わった（実行し直す）')
  }
  for (const mentioned of context.mentionedCodes ?? []) {
    if (mentioned !== evidence.code) {
      problems.push(
        `本文の検証コード（${mentioned}）が、証跡の検証コード（${evidence.code}）と違う（古い要約が混ざっていないか。要約をまるごと貼り直す）`,
      )
    }
  }

  // 基準と、実行の引数（08 §5.1）
  if (context.mergeBase === undefined) {
    notes.push('基準（origin/main）との分岐点が分からないので、記載の基準を確かめていない（git fetch origin main）')
  } else if (evidence.base !== context.mergeBase) {
    if (context.isBaseCovering === true) {
      notes.push(
        `記載の基準（${short(evidence.base)}）は分岐点（${short(context.mergeBase)}）より前で、PR のコミットを全部含む`,
      )
    } else {
      problems.push(
        `記載の基準（${short(evidence.base)}）が分岐点（${short(context.mergeBase)}）と違い、その祖先でもない。commitlint・gitleaks が PR のコミットの一部しか調べていない（--base で狭めた、または基準のコミットが手元に無い）`,
      )
    }
  }
  const scriptArgs = evidence.script.split(/\s+/)
  if (scriptArgs.includes('--no-lock')) {
    problems.push('--no-lock で実行した（PR に貼る結果には使わない。08 §5.1）')
  }
  if (scriptArgs.some((arg) => arg === '--base' || arg.startsWith('--base='))) {
    notes.push('--base を指定して実行した（記載の基準は上で照合した）')
  }

  // 3. 記載の HEAD と今の HEAD
  if (evidence.head !== context.currentHead) {
    if (!context.isAncestor || context.changedSince === undefined) {
      problems.push(
        `記載の HEAD（${short(evidence.head)}）が、今の HEAD（${short(context.currentHead)}）の祖先でない（rebase・別のブランチ）。今の HEAD で実行し直す`,
      )
    } else {
      const code = context.changedSince.filter((file) => !isProse(file))
      if (code.length > 0) {
        problems.push(
          `記載の HEAD（${short(evidence.head)}）から今の HEAD（${short(context.currentHead)}）までに、再検証が要るファイルの変更がある: ${code.join('、')}`,
        )
      } else {
        notes.push(
          `記載の HEAD（${short(evidence.head)}）の後の変更は説明の Markdown だけなので、再検証は要らない（ADR-0010 D2）: ${context.changedSince.join('、') || 'なし'}`,
          `記載の HEAD より後の${context.commitsSince === undefined ? '' : ` ${String(context.commitsSince)} 個の`}コミットは、commitlint・gitleaks・lint・lychee の対象外である。\`pnpm verify:docs\` で実行し直すことを勧める`,
        )
      }
    }
  }

  // 4. 工程
  const byName = new Map(evidence.steps.map((step) => [step.name, step]))
  const known = new Set(context.stepNames)
  const seen = new Set<string>()
  for (const step of evidence.steps) {
    if (seen.has(step.name)) {
      problems.push(`${step.name}: 証跡に 2 回以上ある`)
    }
    seen.add(step.name)
    if (!known.has(step.name)) {
      problems.push(`${step.name}: 知らない工程（verify-local.ts の工程に無い）`)
    }
    if (step.status !== 'skip' && step.exit !== null && step.log === undefined) {
      problems.push(`${step.name}: 実行した工程なのに、ログ（ハッシュと行数）が無い`)
    }
    if (step.status === 'fail') {
      problems.push(`${step.name}: 失敗している`)
    } else if (step.status === 'pass' && step.exit !== 0) {
      problems.push(`${step.name}: 成功なのに終了コードが ${String(step.exit)}`)
    }
  }
  for (const name of context.stepNames) {
    if (!isRequired(context.plan, name)) {
      continue
    }
    const step = byName.get(name)
    if (
      step === undefined &&
      STEPS_ADDED_LATER.includes(name) &&
      context.stepNamesAtHead !== undefined &&
      !context.stepNamesAtHead.includes(name)
    ) {
      // 後から足した工程で、記載の HEAD の verify-local.ts が知らない（工程を足す前の main から分かれた PR）。
      // その HEAD の verify-check.ts で照合したのと同じ判定にする（誤って NG にしない）
      notes.push(
        `${name}: 必要な工程だが、後から足した工程（STEPS_ADDED_LATER）で、記載の HEAD の verify-local.ts はこの工程を知らないので要求しない。main を取り込んだら実行される（08 §5.6）`,
      )
    } else if (step === undefined) {
      problems.push(`${name}: 必要な工程だが、証跡に無い`)
    } else if (step.status === 'skip' && step.reason !== 'benign') {
      problems.push(`${name}: 必要な工程だが、実行していない（${step.reason ?? '理由なし'}）`)
    } else if (step.status === 'pass' && !coversTargets(name, step.command, context.plan)) {
      const targets = name === 'clippy' || name === 'test-rust' ? context.plan.crates : context.plan.packages
      problems.push(
        `${name}: 対象が足りない（実行: ${step.command}。必要: ${context.plan.isFull ? '全体' : targets.join('・')}）`,
      )
    }
  }
  if (context.plan.isFull) {
    notes.push(`今の差分は全部を実行する条件に当たる: ${context.plan.fullReasons.join('、')}`)
  }
  if (context.worktreeHead !== undefined && context.worktreeHead !== context.currentHead) {
    notes.push(
      `照合した作業ツリーの HEAD（${short(context.worktreeHead)}）が今の HEAD（${short(context.currentHead)}）と違う。範囲の計画はこの作業ツリーの cargo metadata・pnpm ls で作ったので、PR の HEAD をチェックアウトして実行すると確実（08 §6.1）`,
    )
  }

  // ログ（作成者が手元で照合するとき）
  if (context.logs !== undefined) {
    for (const step of evidence.steps) {
      if (step.log === undefined) {
        continue
      }
      const actual = context.logs.get(step.log.file)
      if (actual === undefined) {
        problems.push(`${step.name}: ログ ${step.log.file} が無い`)
      } else if (actual.hash !== step.log.hash || actual.lines !== step.log.lines) {
        problems.push(
          `${step.name}: ログ ${step.log.file} が記載と違う（記載 ${step.log.hash}・${String(step.log.lines)} 行、実際 ${actual.hash}・${String(actual.lines)} 行）`,
        )
      }
    }
  }
  return { ok: problems.length === 0, problems, notes }
}

/**
 * 全部の検証（`verify:full`）でも、スキップしてよい工程と、そのわけ（ADR-0013 の D8 の例外の一覧。08 §5.6）。
 * スキップの理由が `benign`（対象が無いだけ）のときに限って許す。ツールの未導入（`missing`）などは許さない。
 * `privacy`（ADR-0013 の D7）は、この一覧に入れない（`private/` が無いときのスキップも、タグの条件を満たさない。D14）。
 */
export const FULL_SKIP_ALLOWED: Readonly<Record<string, string>> = {
  // タグは origin/main と同じコミットに付けるので、基準（origin/main との分岐点）が HEAD そのものになり、
  // 調べるコミットが常に無い。各コミットは、PR の検証で commitlint を通っている
  commitlint: '基準からのコミットが無い（main の HEAD では常にそうなる。各コミットは PR の検証で調べた）',
}

/**
 * 全部の検証の証跡であることの照合（`verify:check --require-full` と `verify:tag`。ADR-0013 の D8・D11）。
 * checkEvidence に加えて、次を確かめ、NG の理由を返す（空なら OK）。
 * 1. 範囲（mode）が全部（`full`）である。
 * 2. 記載の HEAD が、今の HEAD（タグのコミット）と同じである（説明の Markdown だけの変更も許さない）。
 * 3. verify-local.ts の全部の工程が証跡にあり、成功している。スキップは FULL_SKIP_ALLOWED のものだけ
 *    （理由が `benign` のとき）を許す。範囲選択（`scoped`）・`main` に回した工程・`--skip` で外した工程は許さない。
 */
export const checkFullRun = (
  evidence: Evidence,
  context: { readonly currentHead: string; readonly stepNames: readonly string[] },
): readonly string[] => {
  const problems: string[] = []
  if (evidence.mode !== 'full') {
    problems.push(`全部の検証ではない（範囲: ${evidence.mode}）。pnpm verify:full で実行する`)
  }
  if (evidence.head !== context.currentHead) {
    problems.push(
      `記載の HEAD（${short(evidence.head)}）が、タグのコミット（${short(context.currentHead)}）と違う（全部の検証では、後の変更を許さない）`,
    )
  }
  const byName = new Map(evidence.steps.map((step) => [step.name, step]))
  for (const name of context.stepNames) {
    const step = byName.get(name)
    if (step === undefined) {
      problems.push(`${name}: 全部の検証なのに、証跡に無い`)
    } else if (step.status === 'skip') {
      if (step.reason !== 'benign' || !Object.hasOwn(FULL_SKIP_ALLOWED, name)) {
        problems.push(
          `${name}: スキップしている（${step.reason ?? '理由なし'}）。全部の検証では、例外の一覧（FULL_SKIP_ALLOWED）のほかはスキップを許さない`,
        )
      }
    } else if (step.status !== 'pass') {
      problems.push(`${name}: 成功していない（${step.status}）`)
    }
  }
  return problems
}

/** 照合の結果の表示 */
export const formatCheckResult = (evidence: Evidence, result: CheckResult): string => {
  const head = `verify:check: ${result.ok ? 'OK' : 'NG'}（検証コード ${evidence.code}、HEAD ${short(evidence.head)}、${evidence.script}）`
  return [
    head,
    ...result.problems.map((problem) => `- NG: ${problem}`),
    ...result.notes.map((note) => `- 注記: ${note}`),
  ].join('\n')
}
