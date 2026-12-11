// 初版: Claude Code / claude-opus-5-5 / 2026-11-12 (#218)
// verify:local の工程ごとのメモリの計測と、並列度の上限（docs/08_testing.md §5.7）。
// 計算は副作用の無い関数に分け、OS から読む部分（os・/proc）は差し替えられる形にしてテストする。

import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism, freemem, totalmem } from 'node:os'

/** 1 回の採取。`used` はシステム全体の使用メモリ、`tree` は子プロセスの木の RSS の合計（取れないときは undefined） */
export interface MemorySample {
  readonly used: number
  readonly tree: number | undefined
}

/** 1 つの工程のメモリの要約（バイト） */
export interface StepMemory {
  /** システム全体の総メモリ */
  readonly total: number
  /** 工程の開始前の使用メモリ */
  readonly baseline: number
  /** 工程の実行中の、システム全体の使用メモリの最大値 */
  readonly peak: number
  /** 子プロセスの木の RSS の最大値。取れない OS（Windows・macOS）や、採取できなかったときは undefined */
  readonly treePeak: number | undefined
  /** 採取した回数（開始前を除く） */
  readonly samples: number
}

/** 採取の結果を要約する。採取が 0 回（すぐ終わった工程）なら、開始前の値をピークとみなす */
export const summarizeSamples = (total: number, baseline: number, samples: readonly MemorySample[]): StepMemory => {
  let peak = baseline
  let treePeak: number | undefined
  for (const sample of samples) {
    peak = Math.max(peak, sample.used)
    if (sample.tree !== undefined) {
      treePeak = Math.max(treePeak ?? 0, sample.tree)
    }
  }
  return { total, baseline, peak, treePeak, samples: samples.length }
}

/** /proc から読んだ 1 プロセス分の情報 */
export interface ProcEntry {
  readonly ppid: number
  /** RSS（バイト）。読めなかったら undefined */
  readonly rss: number | undefined
}

/**
 * `root` とその子孫の RSS の合計。共有ページを重複して数えるので、実際の使用量より大きめに出る。
 * 親子の関係が循環していても止まる（pid の再利用の途中に読んだ場合など）。
 */
export const treeRss = (root: number, procs: ReadonlyMap<number, ProcEntry>): number | undefined => {
  const children = new Map<number, number[]>()
  for (const [pid, entry] of procs) {
    const list = children.get(entry.ppid) ?? []
    list.push(pid)
    children.set(entry.ppid, list)
  }
  if (!procs.has(root)) {
    return undefined
  }
  const seen = new Set<number>()
  const stack = [root]
  let sum = 0
  while (stack.length > 0) {
    const pid = stack.pop()
    if (pid === undefined || seen.has(pid)) {
      continue
    }
    seen.add(pid)
    sum += procs.get(pid)?.rss ?? 0
    stack.push(...(children.get(pid) ?? []))
  }
  return sum
}

/** `/proc/<pid>/stat` の親 PID。comm に空白や括弧を含みうるので、最後の `)` の後から読む */
export const parsePpid = (stat: string): number | undefined => {
  const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const ppid = Number.parseInt(rest[1] ?? '', 10)
  return Number.isNaN(ppid) ? undefined : ppid
}

/** `/proc/<pid>/status` の VmRSS（kB）をバイトにする。カーネルスレッドなど、行が無ければ undefined */
export const parseVmRss = (status: string): number | undefined => {
  const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status)
  return match?.[1] === undefined ? undefined : Number(match[1]) * 1024
}

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    // 採取の間にプロセスが終わることがある
    return undefined
  }
}

/** Linux の /proc から全プロセスの親子と RSS を読む。/proc が無い OS では undefined */
const readProcs = (): Map<number, ProcEntry> | undefined => {
  let names: string[]
  try {
    names = readdirSync('/proc')
  } catch {
    return undefined
  }
  const procs = new Map<number, ProcEntry>()
  for (const name of names) {
    if (!/^\d+$/.test(name)) {
      continue
    }
    const ppid = parsePpid(readText(`/proc/${name}/stat`) ?? '')
    if (ppid !== undefined) {
      const status = readText(`/proc/${name}/status`)
      procs.set(Number(name), { ppid, rss: status === undefined ? undefined : parseVmRss(status) })
    }
  }
  return procs
}

/** OS から読む部分。テストでは差し替える */
export interface MemoryProbe {
  readonly total: () => number
  readonly used: () => number
  /** `pid` を根とする木の RSS の合計。取れない OS では undefined */
  readonly tree: (pid: number) => number | undefined
}

export const systemProbe: MemoryProbe = {
  total: () => totalmem(),
  // Windows では空き物理メモリ、Linux では MemAvailable（libuv）を引く
  used: () => totalmem() - freemem(),
  tree: (pid) => {
    if (process.platform !== 'linux') {
      return undefined
    }
    const procs = readProcs()
    return procs === undefined ? undefined : treeRss(pid, procs)
  },
}

/** 計測の間隔（ミリ秒）。短すぎると /proc を読む負荷が目立ち、長すぎると短いピークを逃す */
const SAMPLE_INTERVAL_MS = 500

/**
 * 工程の実行中に、一定の間隔でメモリを採取する。`start` の後に子プロセスを起動し、`attach` で PID を渡す。
 * `stop` で要約を返す。タイマーは `unref` するので、止め忘れてもプロセスの終了を妨げない。
 */
export const startSampler = (
  probe: MemoryProbe = systemProbe,
  intervalMs: number = SAMPLE_INTERVAL_MS,
  onSample?: (sample: MemorySample) => void,
): { readonly attach: (pid: number | undefined) => void; readonly stop: () => StepMemory } => {
  const total = probe.total()
  const baseline = probe.used()
  const samples: MemorySample[] = []
  let pid: number | undefined
  const take = (): void => {
    const sample = { used: probe.used(), tree: pid === undefined ? undefined : probe.tree(pid) }
    samples.push(sample)
    onSample?.(sample)
  }
  const timer = setInterval(take, intervalMs)
  timer.unref()
  return {
    attach: (value) => {
      pid = value
    },
    stop: () => {
      clearInterval(timer)
      // 終了の直前の値も 1 回取る（短い工程でも 1 件は入る）
      take()
      return summarizeSamples(total, baseline, samples)
    },
  }
}

/** memory.csv の見出し。列の説明は docs/08_testing.md §5.7 */
const CSV_HEADER = 'time,step,used_bytes,total_bytes,tree_rss_bytes'

/** memory.csv の書き込み。テストでは差し替える */
export interface CsvFs {
  readonly write: (path: string, text: string) => void
  readonly append: (path: string, text: string) => void
  readonly now?: () => Date
  readonly warn?: (message: string) => void
}

const nodeCsvFs: CsvFs = {
  write: (path, text) => {
    writeFileSync(path, text)
  },
  append: (path, text) => {
    appendFileSync(path, text)
  },
}

/**
 * 採取の全件を残す CSV。開始時に作り直し（前回の記録を消す）、採取のたびに 1 行ずつ追記する。
 * 検証が途中で終わっても（Ctrl+C・メモリ不足での強制終了など）、そこまでの記録が残るようにするためである。
 * 書き込みに失敗しても検証は止めず、警告を 1 回だけ出して、以降は書かない。
 */
export const createCsvLog = (
  path: string,
  fs: CsvFs = nodeCsvFs,
): { readonly append: (step: string, sample: MemorySample, total: number) => void } => {
  const now = fs.now ?? (() => new Date())
  const warn =
    fs.warn ??
    ((message: string) => {
      console.warn(message)
    })
  let isBroken = false
  const guard = (action: () => void): void => {
    if (isBroken) {
      return
    }
    try {
      action()
    } catch (error) {
      isBroken = true
      warn(
        `メモリの記録（${path}）を書けなかったので、以降は残さない: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  guard(() => {
    fs.write(path, `${CSV_HEADER}\n`)
  })
  return {
    append: (step, sample, total) => {
      guard(() => {
        const row = [now().toISOString(), step, String(sample.used), String(total), String(sample.tree ?? '')]
        fs.append(path, `${row.join(',')}\n`)
      })
    },
  }
}

const GIB = 1024 ** 3

/** バイトを `12.3GB` の形にする（1024 進。OS のタスクマネージャーの表示に合わせる） */
export const formatGiB = (bytes: number): string => `${(bytes / GIB).toFixed(1)}GB`

/** 要約の表のセル: `9.1GB（61%）/ +2.3GB / 子 1.8GB`。子の RSS が取れないときは省く */
export const formatStepMemory = (memory: StepMemory): string => {
  const ratio = Math.round((memory.peak / memory.total) * 100)
  const delta = memory.peak - memory.baseline
  const parts = [`${formatGiB(memory.peak)}（${String(ratio)}%）`, `+${formatGiB(Math.max(delta, 0))}`]
  if (memory.treePeak !== undefined) {
    parts.push(`子 ${formatGiB(memory.treePeak)}`)
  }
  return parts.join(' / ')
}

/**
 * cgroup（コンテナ）などでプロセスが使えるメモリの上限が総量より小さいときの注記。`os.totalmem()` はホストの総量を返すので、
 * 使用率は上限に対する値ではない（クラウドのコンテナで読み違えないため）。上限が無い・総量以上なら undefined。
 */
export const constraintNote = (total: number, constrained: number | undefined): string | undefined =>
  constrained !== undefined && constrained > 0 && constrained < total
    ? `（cgroup などによる上限 ${formatGiB(constrained)}。使用率は総量に対する値で、上限に対する値ではない）`
    : undefined

/** 全工程のうち、システム全体の使用メモリが最大だった工程。計測が 1 つも無ければ undefined */
export const peakOf = (
  entries: readonly { readonly step: { readonly name: string }; readonly memory?: StepMemory }[],
): { readonly name: string; readonly memory: StepMemory } | undefined => {
  let best: { readonly name: string; readonly memory: StepMemory } | undefined
  for (const { step, memory } of entries) {
    if (memory !== undefined && (best === undefined || memory.peak > best.memory.peak)) {
      best = { name: step.name, memory }
    }
  }
  return best
}

/** 並列度の上限。値は、各ツールが読む環境変数にそのまま渡す */
export interface Limits {
  /** cargo の並列ジョブ数（`CARGO_BUILD_JOBS`） */
  readonly cargoJobs: number
  /** Vitest の 1 パッケージあたりの worker 数（`VITEST_MAX_WORKERS`） */
  readonly vitestWorkers: number
  /** `pnpm -r` で同時に実行するパッケージ数（`pnpm_config_workspace_concurrency`） */
  readonly pnpmConcurrency: number
}

/** 上限の値と、その出どころ（既定値か、実行者が環境変数で与えたか） */
export interface ResolvedLimits {
  readonly limits: Limits
  readonly env: Readonly<Record<string, string>>
  readonly overridden: readonly string[]
}

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

/**
 * 既定の上限を CPU 数と総メモリから決める（docs/08_testing.md §5.7）。
 * - cargo: rustc の 1 ジョブは Typst の依存で最大 2GB ほど使うとみて、総メモリの半分に収まる数（CPU 数が上限）。
 * - pnpm -r: 2 パッケージまで同時に実行する（既定の 4 では Vitest・vue-tsc が 4 つ並ぶ）。
 * - Vitest: 1 パッケージあたり、CPU の 1/4 と 8GB ごとに 1 の小さい方（最低 1）。2 並列で全体の半分ほど。
 * 3 つの worktree を並行するとき、検証（排他ロックで 1 つだけ）以外にエディタ・開発サーバーが動くので、
 * 検証が使うのは総メモリの半分ほどにとどめる。
 */
export const defaultLimits = (cpus: number, totalBytes: number): Limits => {
  const totalGiB = totalBytes / GIB
  return {
    cargoJobs: clamp(Math.floor(totalGiB / 2 / 2), 1, Math.max(cpus, 1)),
    vitestWorkers: Math.max(1, Math.min(Math.floor(cpus / 4), Math.floor(totalGiB / 8))),
    pnpmConcurrency: 2,
  }
}

/** 環境変数の名前と、Limits のキーの対応 */
export const LIMIT_ENV = {
  cargoJobs: 'CARGO_BUILD_JOBS',
  vitestWorkers: 'VITEST_MAX_WORKERS',
  pnpmConcurrency: 'pnpm_config_workspace_concurrency',
} as const satisfies Record<keyof Limits, string>

/**
 * 上書きの値を読む。受け付けるのは、先頭が 0 でない 10 進の正の整数で、安全な整数（2^53 - 1 以下）の範囲のものだけ。
 * 空白・符号・小数・指数・16 進・区切りの `_`・全角数字・桁あふれ（`Number` では Infinity になる）は undefined にする。
 * ツールによって解釈が割れる値を、そのまま子プロセスへ渡さないためである。
 */
export const parseLimitValue = (raw: string | undefined): number | undefined => {
  if (raw === undefined || !/^[1-9][0-9]*$/.test(raw)) {
    return undefined
  }
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : undefined
}

/** 既定値に、実行者が環境変数で与えた値を重ねる。不正な値（parseLimitValue）は無視して既定値を使う */
export const resolveLimits = (defaults: Limits, env: Readonly<Record<string, string | undefined>>): ResolvedLimits => {
  const limits: Record<keyof Limits, number> = { ...defaults }
  const overridden: string[] = []
  for (const key of Object.keys(LIMIT_ENV) as (keyof Limits)[]) {
    const value = parseLimitValue(env[LIMIT_ENV[key]])
    if (value !== undefined) {
      limits[key] = value
      overridden.push(LIMIT_ENV[key])
    }
  }
  return {
    limits,
    env: {
      [LIMIT_ENV.cargoJobs]: String(limits.cargoJobs),
      [LIMIT_ENV.vitestWorkers]: String(limits.vitestWorkers),
      [LIMIT_ENV.pnpmConcurrency]: String(limits.pnpmConcurrency),
    },
    overridden,
  }
}

/** 実行しているマシンの既定値に、環境変数の上書きを重ねたもの */
export const machineLimits = (env: Readonly<Record<string, string | undefined>> = process.env): ResolvedLimits =>
  resolveLimits(defaultLimits(availableParallelism(), totalmem()), env)

/** 要約の 1 行: `CARGO_BUILD_JOBS=3・VITEST_MAX_WORKERS=1・pnpm_config_workspace_concurrency=2（上書き: …）` */
export const formatLimits = (resolved: ResolvedLimits): string => {
  const values = Object.entries(resolved.env).map(([key, value]) => `${key}=${value}`)
  const source = resolved.overridden.length === 0 ? '既定値' : `環境変数で上書き: ${resolved.overridden.join('・')}`
  return `${values.join('・')}（${source}）`
}
